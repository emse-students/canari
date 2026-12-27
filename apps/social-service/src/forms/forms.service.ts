/* eslint-disable */
import { formAreaRefusal } from '../common/form-refusal-codes';
import { UsageActivity } from '../usage/usage-activity';
import { mapWithConcurrency } from '../common/map-with-concurrency';
import { assertMayCollect } from '../associations/collection-policy';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Raw, Repository, type EntityManager } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Form } from './entities/form.entity';
import { retireForms } from './retire-forms';
import { violatesUniqueIndex } from '../common/pg-errors';
import {
  FORM_NO_PAYMENT_METHOD,
  FORM_ONLINE_PAYMENT_NOT_OFFERED,
  acceptsCash,
  acceptsOnline,
  onlineOffered,
  publishPaymentRefusal,
} from './payment-offer';
import {
  FORM_WINDOW_CLOSED,
  FORM_WINDOW_NOT_YET,
  FORM_WINDOW_OPEN,
  assertMayCloseAt,
  FORM_CLOSING_DATE_NOT_OPEN,
  FORM_CLOSING_DATE_PAST,
  assertWindowOrdered,
  formWindowState,
} from './form-window';
import { formsAskedStillOpen, keepFormOpen } from './stale-open-forms';
import { FORM_DRAFT, FORM_PUBLISHED, respondentFormWhere, type FormStatus } from './form-status';
import { managesForm, managesFormInside, readsFormAnswers, rewritesForm } from './form-ownership';
import {
  FORM_CHANGED_SINCE_REVISION,
  FORM_DRAFT_CONFLICT,
  FORM_DRAFT_EMPTY,
  FORM_DRAFT_INVALID,
  FORM_DRAFT_MALFORMED,
  closeFormDraft,
  formChangedSinceRevision,
  formsWithUnpublishedChanges,
  isStorableDraftDocument,
  readFormDraft,
  writeFormDraft,
  type FormDraftState,
} from './form-draft-revision';
import { plainToInstance } from 'class-transformer';
import { normaliseFormBlocks, questionItemsOf, withoutBlockAnswers } from './form-blocks';
import { validate, type ValidationError } from 'class-validator';

/** Every constraint a validation refused, nested ones (a question, an option) included, as the pipe says them. */
function validationMessages(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((e) => {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    const own = Object.values(e.constraints ?? {}).map((c) => (prefix ? `${path}: ${c}` : c));
    return [...own, ...validationMessages(e.children ?? [], path)];
  });
}
import {
  PENDING_HOLD_CUTOFF_SQL,
  PAYMENT_REQUEST_LIFETIME_SECONDS,
  PREVIOUS_PAYMENT_OPEN,
  PREVIOUS_PAYMENT_UNVERIFIED,
  ALREADY_ANSWERED,
  answerHoldingWhere,
  pickShownAnswer,
  SETTLED_PAYMENT_STATUSES,
  CONFIRMABLE_PAYMENT_STATUSES,
  CALLBACK_CONFIRMABLE_PAYMENT_STATUSES,
  LYDIA_REQUEST_UUID_RE,
  SETTLED_REFUSED_REQUEST_STATES,
  livePaymentDueWhere,
  livePendingAtClockWhere,
  livePendingWhere,
  lockFormSeats,
  overCapacityFirst,
  seatHoldingWhere,
  countSeatsTaken,
  countLiveSeatHolds,
  SEAT_HOLD_SECONDS,
  SEAT_HOLD_NOT_AVAILABLE,
  LIVE_SEAT_HOLD_SQL,
  toRequestState,
  type RequestState,
} from './seat-hold';
import {
  PAYMENT_IN_PROGRESS,
  PAYMENT_NOT_RESUMABLE,
  PAYMENT_PRICE_CHANGED,
  ISSUE_UNKNOWN_STUCK_TAG,
  ISSUE_UNKNOWN_UNREADABLE_TAG,
  namesRequest,
  oldRequestSettleable,
  resumableWhere,
  resumeRowRefusal,
  type PaymentCancelOrigin,
  type ResumableAnswer,
  type ResumeRowRefusal,
} from './payment-resume';
import {
  CASH_ALREADY_PAID_ONLINE,
  CASH_SWITCH_LOST_AFTER_CANCEL,
  FORM_CASH_NOT_OFFERED,
  PAYMENT_ISSUE_WITHDRAWN,
  PAYMENT_NOT_SWITCHABLE,
  cashSwitchRowRefusal,
  paidOnline,
  type CashSwitchCaller,
  type CashSwitchOutcome,
} from './payment-cash-switch';
import { CASH_REMINDER_LEAD_MS, cashReminderDueAt, type DueCashReminder } from './cash-reminder';
import {
  PAYMENT_DUE,
  WAITING,
  capacityFreed,
  nextWaitlistOrder,
  promoteFromWaitlist,
  onlineCollectsThrough,
  planPromotion,
  staysWaiting,
  promotionPayable,
  promoteWaitingRow,
  waitingLast,
  waitlistApplies,
  waitlistRank,
  type PromotedAnswer,
  type OnlineCollects,
  type WaitlistTrigger,
} from './waitlist';
import {
  applyAnswerFactors,
  assertSeatsAndEarlyBirdConfig,
  earlyBirdAppliedPercent,
  parseSeatsRequest,
  seatsFit,
} from './seats-and-early-bird';
import { FormWaitlistNoticeService } from './waitlist-notice.service';
import { computeFormResults, type FormResults, type ResultsItem } from './form-results';
import { Submission } from './entities/submission.entity';
import {
  ANONYMOUS_BATCH_SIZE,
  anonymousAnswerWeekOf,
  heldAnswerCount,
  holdAnonymousAnswer,
  releaseHeldAnswers,
} from './anonymous-answer-batches';
import { OpeningReminder } from '../openings/entities/opening-reminder.entity';
import {
  askOpening,
  cancelOpening,
  countUntoldOpenings,
  followOpeningMove,
  isTold,
} from '../openings/opening-reminders';
import { FormRespondent } from './entities/form-respondent.entity';
import { CreateFormDto, DuplicateFormDto, SubmitFormDto } from './dto/form.dto';
import {
  FORM_DUPLICATE_IMAGE_COPY_FAILED,
  FORM_DUPLICATE_IMAGE_UNAVAILABLE,
  duplicateInput,
  inputFromForm,
  trimmedOrNull,
} from './form-duplicate';
import axios from 'axios';
import * as ExcelJS from 'exceljs';
import { safeWorksheetName } from '../utils/worksheet-name';
import {
  answerText,
  commentKey,
  otherKey,
  commentText,
  otherText,
  type AnswerQuestion,
  type AnswerWords,
} from './answer-text';
import { normaliseChoiceNotes, settleAnswerNotes } from './choice-notes';
import { paymentMethodOf } from './payment-method';
import {
  assertOptionPlaces,
  assertRowReenters,
  OPTION_FULL,
  fullOptionsOf,
  hasOptionQuota,
  normaliseOptionQuotas,
  optionsOverbookedByRow,
  freesAPlace,
  quotaOptionsOf,
} from './option-quota';
import { assertGuestMenuConfig, normaliseGuestMenus, settleGuestMenus } from './guest-menu';
import type { AnswerFormatRule } from './answer-format';
import {
  dropEmptyAnswers,
  isPlainNumberText,
  normaliseAnswerFormats,
  settleAnswerFormats,
} from './answer-format-rules';
import { LEGACY_IDENTITY_EXPORT_LABELS, type ExportLabels } from './export-labels';
import {
  conditionNamesProfile,
  formConfigConflicts,
  type FormConfigConflict,
  type FormOptionState,
} from './form-option-rules';
import {
  FormFilesService,
  fileAnswersOf,
  hasFileQuestion,
  type AnswerFileState,
} from './form-files.service';
import { assertReviewerReachesAssociation } from '../associations/review-cohort-reach';
import { ReviewCohortBoundaryException, sameSideOfReviewCohort } from '../review-cohort';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { resolveCheckoutCallbackUrl } from '../common/checkout-callback-url';
import { withSubmissionReturnKey } from './return-url-key';
import { formOrderRef } from './form-order-ref';
import { FormBalanceSettlement } from './balance-settlement';
import { BALANCE_REMINDER_DUE_SQL, type DueBalanceReminder } from './balance-reminder';
import {
  amountDueNow,
  assertDepositConfig,
  balanceAskable,
  balanceOf,
  depositFor,
  paidSoFar,
  phaseOf,
  statusForLandedPayment,
} from './form-instalments';
import { requestAccountOf } from './request-account';
import {
  GUEST_RECEIPT_NOT_FOUND,
  guestReference,
  hashGuestReceipt,
  isGuestReceiptShape,
  newGuestReceipt,
  toGuestReceiptView,
  type GuestReceiptView,
} from './guest-receipt';
import { GUEST_PENDING_CEILING, GUEST_PENDING_LIMIT, guestVisitorKey } from './guest-visitor';
import { UserTagService } from '../users/user-tag.service';
import { cotisationGrantRefusal } from '../associations/product-checkout';
import { formTierRefusal, type FormTierRank } from '../associations/tier-pricing';
import { PurchaseRecordService } from '../users/purchase-record.service';
import { receivedStatus } from '../users/entities/purchase-record.entity';
import { PricingFactsService } from '../pricing/pricing-facts.service';
import { toManagerView, toSubmitterView, type OwnAnswerView } from './submission.projection';
import { respondentGroupRefusal, respondentIds } from './form-respondents';
import type { ReviewPatch } from './answer-review';
import {
  askedFields,
  askedGuestFields,
  guestIdentityFor,
  guestPayerEmail,
  legacyGuestFieldsMerge,
  storedGuestFields,
} from './guest-identity';
import {
  DEFAULT_ACCOUNT_FIELDS,
  accountSnapshot,
  announcedMatchesJoined,
  anonymousMemberSnapshot,
  askedDeclaredFields,
  askedOfMember,
  declaredIdentityFor,
  joinedAccountFields,
  joinsBeyondCursus,
  joinsNeedCore,
  legacyNameIds,
  ANONYMOUS_CURSUS_JOIN_MIN_CLIENT_VERSION,
  predatesAnonymousCursusJoin,
  predatesDeclaredFields,
  identityCells,
  identityColumnsOf,
  formTag,
  identityFormId,
  respondentNames,
  storedRespondentFields,
  type RespondentIdentity,
  type SharedAccountFields,
} from './respondent-identity';
import { cursusSourceOf, showsCursusSource } from './respondent-source';
import {
  describeCursus,
  dimensionsNeedProfile,
  needsProfile,
  type AudienceCondition,
  type PricingFacts,
} from '../pricing/audience';
import { displaySlices, quoteSubmission, sliceOffersNothing, type CursusSlice } from './form-quote';
import { FORM_COTISATION_HELD, submitRefusalCode, type SubmitRefusalCode } from './submit-refusal';
import {
  answerEditOff,
  answerLocked,
  answerNotEditable,
  answerNotFound,
  priceSnapshot,
  rowLockedItemIds,
  sameAnswer,
} from './answer-edit';
import { pricedQuestionIds, type PriceMatrix, type PricingView } from '../pricing/price-matrix';
import { loadGrid, NO_GRID } from '../grid/grid';
import { criteriaContextFor, parseAudienceCondition, parsePriceMatrix } from '../pricing/validate';
import {
  answerSelections,
  normaliseCondition,
  profileHiddenItemIds,
  visibleItemIds,
  type ConditionalItem,
} from './visibility';
import {
  assertDeclaredOptionAnswers,
  assertMultipleChoiceGridOneGroup,
  assertUniqueItemIds,
  decidesPrice,
  freeFallbackCells,
  isChoiceQuestion,
  type PricedItem,
} from './answer-options';
import {
  ANSWER_MAX_SELECTIONS,
  ANSWER_MAX_TEXT_LENGTH,
  assertFormItemsShape,
  FORM_ANSWER_MISSING,
  FORM_ANSWER_PAID,
  FORM_ANSWER_TOO_LONG,
  FORM_ANSWER_TOO_MANY_SELECTIONS,
  FORM_CLOSED,
  FORM_RESPONDENT_FIELDS_CHANGED,
  FORM_COMBINATION_UNAVAILABLE,
  FORM_FILE_NEEDS_ACCOUNT,
  FORM_FULL,
  FORM_NOT_OPEN_YET,
  FORM_SIGN_IN_REQUIRED,
  formRefusal,
  isQuestionAnswered,
  PAID_SUBMISSION_STATUSES,
  withNormalisedGridAnswers,
} from './answer-bounds';
import { coreUrl } from '../internal/service-urls';
import { internalCoreRequestConfig } from '../internal/core-request';
import {
  amountOutOfRange,
  coreRefusedRequest,
  mapCorePaymentError,
  lydiaReadinessRefusal,
  lydiaRefusalDetail,
  PROVIDER_MAX_AMOUNT_CENTS,
  PROVIDER_MIN_AMOUNT_CENTS,
} from '../common/core-payment-error';
import { LYDIA_BRIDGE_LOG_TAG } from '../associations/lydia-account-bridge';
import { isAssociationArchived } from '../associations/association-archived';
import { PAYMENTS_DISABLED_MESSAGE } from '../associations/payment-delegation.util';
import { FormOrganiserAlertService } from './organiser-alert.service';
import {
  FormItemImagesService,
  QuestionImageUnavailableError,
  questionImageId,
  questionImageIds,
  questionImageUrl,
} from './form-item-images.service';
import {
  isProductGridItem,
  normaliseProductGridItems,
  priceProductGridAnswer,
  productGridItems,
  productGridPriceFingerprint,
  productGridsCharge,
  productGridsNameCotisation,
  productGridsNeedProfile,
  respondentItems,
  type ProductGridFormContext,
} from './product-grid';
import {
  productGridOrdered,
  productGridTotalCents,
  type ProductGridLine,
  type ProductGridPrices,
} from './product-grid-contract';
import {
  addProductGridSheets,
  assertExportFormatFits,
  csvSheetName,
  productGridExportLabels,
  sheetAsCsv,
  type SubmissionsExportFormat,
} from './product-grid-export';
import { refusalBody } from '../common/refusal-body';

/** The typed 400 refusing a `draft` flag on an edit: publishing is its own route. */
export const FORM_DRAFT_FLAG_ON_EDIT = 'FORM_DRAFT_FLAG_ON_EDIT';

/** Generates a short random ID with the given prefix, e.g. "item_a3b9x1". */
function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('base64url')}`;
}

/**
 * Whether a form can charge a submitter: payment switched on, a base price, a grid cell above 0, or
 * a choice option with a supplement - each of which `submit` turns into a total above 0.
 */
export function chargesMoney(input: CreateFormDto): boolean {
  if (input.requiresPayment === true || (input.basePrice ?? 0) > 0) return true;
  const cells = (input.priceMatrix as PriceMatrix | null | undefined)?.cells;
  if (cells && Object.values(cells).some((c) => (c ?? 0) > 0)) return true;
  if (productGridsCharge(input.items)) return true;
  return ((input.items ?? []) as PricedItem[]).some((item) => decidesPrice(item, new Set()));
}

/** JSON with every object's keys sorted: two documents that differ only in key order compare equal. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Everything that sets what a form charges, as one comparable string: the base price, the payment
 * switch, the grid (key-order-insensitive), every choice option's supplement and every priced grid
 * question's prices.
 */
export function priceFingerprint(form: CreateFormDto): string {
  const supplements = ((form.items ?? []) as PricedItem[])
    .filter(isChoiceQuestion)
    .flatMap((item) =>
      (item.options ?? []).map((o, i) => [item.id, o.id ?? i, o.priceModifier ?? 0])
    );
  return stableJson({
    base: form.basePrice ?? 0,
    pay: form.requiresPayment === true,
    grid: form.priceMatrix ?? null,
    supplements,
    productGrids: productGridPriceFingerprint(form.items),
  });
}

/** Whether a form takes answers now: `formWindowState`, the one rule. */
function isFormOpen(form: Pick<Form, 'opensAt' | 'closedAt'>): boolean {
  return formWindowState(form) === FORM_WINDOW_OPEN;
}

/**
 * Refuses an answer - a submit or an edit - to a form that is not open: before its opening, or
 * after its end (`closedAt`, its end date or the manager's close). Typed, worded by the page.
 */
function assertFormOpen(form: Pick<Form, 'opensAt' | 'closedAt'>): void {
  const state = formWindowState(form);
  if (state === FORM_WINDOW_NOT_YET) {
    throw formRefusal(FORM_NOT_OPEN_YET, 'The form is not open yet.');
  }
  if (state === FORM_WINDOW_CLOSED) {
    throw formRefusal(FORM_CLOSED, 'The form is closed.');
  }
}

/**
 * Validates answer sizes to prevent oversized payloads, for a submit and an edit alike. The DTO
 * already bounds them for an HTTP caller (`IsValidAnswers`); this holds for any caller, with the
 * typed code the page words (the textarea's `maxlength` keeps a person from ever meeting it).
 */
function assertAnswerSizes(answers: Record<string, unknown> | undefined): void {
  for (const [key, value] of Object.entries(answers ?? {})) {
    if (typeof value === 'string' && value.length > ANSWER_MAX_TEXT_LENGTH) {
      throw formRefusal(
        FORM_ANSWER_TOO_LONG,
        `Answer for field ${key} exceeds ${ANSWER_MAX_TEXT_LENGTH} characters`,
        key
      );
    }
    if (Array.isArray(value) && value.length > ANSWER_MAX_SELECTIONS) {
      throw formRefusal(
        FORM_ANSWER_TOO_MANY_SELECTIONS,
        `Answer for field ${key} has too many selections (max ${ANSWER_MAX_SELECTIONS})`,
        key
      );
    }
  }
}

/**
 * The options of a form that can rule each other out, as the ONE shared rule reads them
 * (`form-option-rules.ts`, the editor's copy byte for byte). `takesPayment` counts every price
 * source and a cash flag or a grid even at 0: an anonymous form refuses each, since any of them
 * puts a payer's name on the answer.
 */
function formOptionStateOf(input: CreateFormDto & { anonymous?: boolean }): FormOptionState {
  return {
    anonymous: input.anonymous === true,
    isPublic: input.isPublic === true,
    takesPayment:
      chargesMoney(input) || input.priceMatrix != null || input.allowCashPayment === true,
    grantsCotisation: input.grantsCotisation === true,
    restrictsAudience:
      input.submitCondition != null || (input.items ?? []).some(hasProfileCriterion),
    hasFileQuestion: hasFileQuestion(input.items),
    hasOptionQuota: hasOptionQuota(input.items),
    allowsAnswerEdit: input.allowAnswerEdit === true,
    joinsAccountBeyondCursus: joinsBeyondCursus(input.respondentFields),
    joinsCursusUnasked:
      input.anonymous === true &&
      joinedAccountFields({ anonymous: true, respondentFields: input.respondentFields }).includes(
        'cursus'
      ) &&
      !askedDeclaredFields(input.guestFields).includes('cursus'),
  };
}

/**
 * The sentence each refusal carries beside its code - dev-facing, the editor words its own from the
 * code (`formOptionConflict.ts`).
 */
/**
 * An anonymous form that asks a guest for a name or an e-mail (`guest-identity.ts`). Not one of
 * the shared rule's option pairs (`form-option-rules.ts`): the editor never sends guest fields on
 * an anonymous form, so only the server needs to judge it.
 */
const FORM_ANONYMOUS_GUEST_IDENTITY = 'FORM_ANONYMOUS_GUEST_IDENTITY' as const;

/** Every code a save is refused with for options that rule each other out. */
type FormSaveConflict = FormConfigConflict | typeof FORM_ANONYMOUS_GUEST_IDENTITY;

const FORM_CONFLICT_MESSAGE: Record<FormSaveConflict, string> = {
  FORM_ANONYMOUS_GUEST_IDENTITY:
    'An anonymous form cannot ask a guest for a name or an e-mail: it promised not to keep who answered.',
  FORM_ANONYMOUS_PAYMENT:
    'An anonymous form must be free: a payment or a cotisation grant identifies the submitter.',
  FORM_ANONYMOUS_COTISATION_GRANT:
    'An anonymous form cannot grant a cotisation: a cotisation is granted to an account.',
  FORM_ANONYMOUS_FILE:
    'An anonymous form cannot ask for a file: a file is tied to the account that uploads it.',
  FORM_ANONYMOUS_ACCOUNT_FIELDS:
    'An anonymous form can read only the promo and formation from an account: a name, a status or a campus read from it would name the person. A status or a campus can be asked of the respondent; a name never is.',
  FORM_ANONYMOUS_CURSUS_NOT_ASKED:
    'An anonymous form that reads the cursus from the account must also ask it: a guest has no account and declares it.',
  FORM_ANONYMOUS_OPTION_QUOTA:
    'An anonymous form cannot limit an option: its answers wait for their batch, outside the count a quota reads.',
  FORM_ANONYMOUS_ANSWER_EDIT:
    'An anonymous form cannot let an answer be changed: its answers name nobody who could reopen one.',
  FORM_PUBLIC_AUDIENCE:
    'A public form cannot depend on who answers: a guest has no profile to match a criterion ' +
    'against.',
  FORM_PUBLIC_COTISATION_GRANT:
    'A public form cannot grant a cotisation: a guest has no account to grant it to.',
  FORM_PUBLIC_GUEST_TIER_UNAVAILABLE:
    'A public form must leave its guests a price: a guest pays the "everyone else" tier of every ' +
    'criterion on promo, formation or cotisation, and every such cell is marked unavailable.',
};

/** Whether a question is shown or hidden by who the person IS - a promo, a formation, a cotisation. */
function hasProfileCriterion(item: any): boolean {
  return conditionNamesProfile(normaliseCondition(item));
}

/** Where a submission comes from: a signed-in member, or a guest on a public form's link. */
export type SubmitOrigin = 'member' | 'guest';

/**
 * What the controller adds to a submit body from the request's headers, never from the body (the
 * global `whitelist` strips an undeclared body property): the build the client names in
 * `X-Canari-Client-Version`, undefined when it names none - an older store build.
 */
export interface SubmitClient {
  clientVersion?: string;
  /**
   * A GUEST's file claims, `fileId -> claim secret` (declared on `GuestSubmitFormDto`, so the one
   * exception to "never from the body"): `FormFilesService.attachGuest` attaches a file only to the
   * answer that quotes the secret its upload was answered with.
   */
  fileClaims?: Record<string, string>;
}

/** Dynamic form engine: creation, submission (with optional online checkout), exports, and submission lifecycle. */
/** The part of a form item the XLSX export needs: a column header, its key, and how to read an answer. */
type FormItemLike = AnswerQuestion & AnswerFormatRule & { id: string; label: string };

/** The durable flags a landed payment's effects are claimed through (migrations 084 and 102). */
type FulfilmentFlag =
  | 'cotisationGrantedAt'
  | 'purchaseRecordedAt'
  | 'balanceRecordedAt'
  | 'organiserNotifiedAt';

/** The 400 refusing a create's idempotency key on an edit. */
export const FORM_CREATE_KEY_ON_EDIT = 'FORM_CREATE_KEY_ON_EDIT';

/** The 409 refusing a create key replayed for another association than the form it made. */
export const FORM_CREATE_KEY_REUSED = 'FORM_CREATE_KEY_REUSED';

/** The 410 refusing a create key whose form was deleted (archived) since. */
export const FORM_CREATE_KEY_GONE = 'FORM_CREATE_KEY_GONE';

/**
 * The 400 refusing to move a PUBLISHED form to another association (or to none): its answers,
 * payments, refunds, reminders and attachments are the association's it was published under.
 */
export const FORM_ASSOCIATION_FIXED = 'FORM_ASSOCIATION_FIXED';

/**
 * The 409 refusing to move a PUBLISHED form's opening EARLIER while people asked to be told of it
 * and are not yet: the move pushes them (owner, 2026-11-17, (B)). Carries `askers`, the count, so
 * the editor names it; the same edit sent with `confirmOpeningNotify` equal to that count goes
 * through (a count that moved since the editor read it is refused again).
 */
export const FORM_OPENING_NOTIFIES = 'FORM_OPENING_NOTIFIES';

/**
 * The 403 refusing a form for an association whose forms the actor does not manage: a create naming
 * it, or a DRAFT moved from or to it, needs MANAGE_FORMS there (`mayAct`: a BDE super-admin and a
 * global admin included). Owner, 2026-11-14: only the members holding "gérer les formulaires"
 * manage an association's forms - membership alone never did.
 */
export const FORM_ASSOCIATION_NOT_YOURS = 'FORM_ASSOCIATION_NOT_YOURS';

/**
 * The 403 refusing to REWRITE a form (its text, questions, images) to anyone but the organiser's own
 * `MANAGE_FORMS` members or a personal form's owner (owner, 2026-11-15, decision 8): the platform
 * admin and a parent BDE's super-admin regulate (close, delete, read the answers), never rewrite.
 */
export const FORM_REWRITE_OWNER_ONLY = 'FORM_REWRITE_OWNER_ONLY';

/**
 * The 400 refusing to move a draft to an association that is not one: an id that is no UUID, or
 * names no association (`forms."associationId"` carries no foreign key, so nothing else would).
 */
export const FORM_ASSOCIATION_UNKNOWN = 'FORM_ASSOCIATION_UNKNOWN';

/** A UUID in its canonical textual form - what `associations.id` holds. */
/**
 * THE OWNER OF A `cashSwitchClaimId`, carried in the token itself (the column is a `uuid`, so no
 * prefix fits and a new column would need a migration): a retry's claim (`claimRetrySettle`) is a
 * v4 uuid whose version nibble is rewritten to `8`; a switch to cash keeps the plain v4. The switch
 * REFUSES a retry-owned claim, the retry refuses any claim: one press settles a row at a time.
 */
const RETRY_CLAIM_VERSION = '8';
function newRetryClaimToken(): string {
  const id = crypto.randomUUID();
  return `${id.slice(0, 14)}${RETRY_CLAIM_VERSION}${id.slice(15)}`;
}
/** Whether a claim token was minted by a retry (`newRetryClaimToken`). */
function isRetryClaimToken(token: string): boolean {
  return token.charAt(14) === RETRY_CLAIM_VERSION;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An association id as a log names it: its first 8 characters, or `none` for a personal form. */
const assocLabel = (id: string | null) => id?.slice(0, 8) ?? 'none';

/** The unique index of a create key per owner (migration 146). */
const FORMS_OWNER_CLIENT_CREATE_ID = 'forms_owner_client_create_id';

/** Whether `err` is the claim refusing a question image bound to another form. */
function isImageNotYours(err: unknown): boolean {
  if (!(err instanceof HttpException)) return false;
  const body = err.getResponse();
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { code?: string }).code === 'QUESTION_IMAGE_NOT_YOURS'
  );
}

/**
 * What a submit (or a payment resume) answers: the answer's id, and how it continues - Lydia's
 * payer page (`checkoutUrl`), a payment found already made (`alreadyPaid`), cash awaited
 * (`cashPayment`, with a guest's `reference`), or a provider that issued no page (`message`).
 * Ids and flags only: the words are the client's. An anonymous answer held for its batch carries
 * no id (`held`): it is not a submission yet, and an id would pair the request with its later row.
 */
export interface SubmitOutcome {
  submissionId?: string;
  held?: true;
  checkoutUrl?: string;
  message?: string;
  alreadyPaid?: boolean;
  cashPayment?: boolean;
  reference?: string;
  /**
   * The answer was put on the form's waiting list (`waitlist.ts`): nothing is charged and no seat is
   * held; `waitlistRank` is its place in line, 1 for the first.
   */
  waiting?: true;
  waitlistRank?: number;
}

/** What freed a seat in `moveLockedSubmission`, as the waiting list names it in its logs. */
function freeingTrigger(
  from: string,
  cancelledBy: PaymentCancelOrigin | undefined
): WaitlistTrigger {
  if (from === 'pending_cash') return 'cash-cancel';
  if (cancelledBy === 'member') return 'member-cancel';
  if (cancelledBy === 'provider') return 'provider-release';
  if (cancelledBy === 'unissued') return 'unissued-release';
  return 'manager-cancel';
}

/**
 * The `code` of the 409 leaving the waiting list, or promoting from it by hand, gets when the answer
 * no longer waits: promoted meanwhile, removed, or never on the list. The client words it.
 */
export const WAITLIST_ANSWER_NOT_WAITING = 'WAITLIST_ANSWER_NOT_WAITING';

/**
 * The `code` of the 409 a promotion by hand gets when the answer would owe a payment the form
 * cannot take now (`promotionPayable`, `waitlist.ts`): online switched off, or an association that
 * cannot collect online, for an online answer; cash switched off for a cash one - the registration
 * could not be paid. The manager makes the mode payable again, or removes the answer. The client
 * words it.
 */
export const WAITLIST_NO_PAYMENT_PATH = 'WAITLIST_NO_PAYMENT_PATH';
/** A by-hand promotion of an answer whose person already paid over capacity and whose option is full. */
export const WAITLIST_PAID_TWIN_FULL = 'WAITLIST_PAID_TWIN_FULL';
/** A by-hand promotion of an answer whose option has no place left (nothing was paid). */
export const WAITLIST_OPTION_FULL = 'WAITLIST_OPTION_FULL';

/**
 * Forms `summaries` reads at once. One form costs about seven queries (`get` plus `hasSubmission`), so
 * the 50-id cap would otherwise be ~350 concurrent queries per feed render; six keeps one request to
 * roughly forty in flight, well inside the pool, for a page that is a handful of forms in practice.
 */
export const FORM_SUMMARIES_CONCURRENCY = 6;

/** What a read of an unnamed request by its order_ref answers when it decided nothing: the reason,
 * and the cause when Lydia could not be asked at all (a transient failure, not a stuck request). */
type UnpaidRead = { reason: string; unreadableCause?: string };

@Injectable()
export class FormsService {
  private readonly logger = new Logger(FormsService.name);

  /** Whether a form's association can collect online now, for the waiting list (`promotionPayable`). */
  private readonly onlineCollects: OnlineCollects;

  constructor(
    @InjectRepository(Form) private readonly formRepo: Repository<Form>,
    @InjectRepository(Submission) private readonly submissionRepo: Repository<Submission>,
    @InjectRepository(OpeningReminder) private readonly reminderRepo: Repository<OpeningReminder>,
    private readonly configService: ConfigService,
    private readonly associationsService: AssociationsService,
    private readonly userTagService: UserTagService,
    private readonly purchaseRecordService: PurchaseRecordService,
    private readonly pricingFacts: PricingFactsService,
    @InjectRepository(FormRespondent) private readonly respondentRepo: Repository<FormRespondent>,
    private readonly formFiles: FormFilesService,
    private readonly organiserAlert: FormOrganiserAlertService,
    private readonly formItemImages: FormItemImagesService,
    private readonly usage?: UsageActivity,
    // The waiting list's one notice (`waitlist-notice.service.ts`). Always injected by Nest; a unit
    // spec that never promotes anyone may leave it out, and a promotion told without it is an ERROR.
    private readonly waitlistNotice?: FormWaitlistNoticeService,
    // The seam a refund settles an open balance request through (`balance-settlement.ts`).
    balanceSettlement?: FormBalanceSettlement
  ) {
    this.onlineCollects = onlineCollectsThrough(associationsService);
    // What a converted promotion buys runs after the commit of WHICHEVER promoter converted it - a
    // refund or an association collecting again included (`FormWaitlistNoticeService.afterCommit`).
    waitlistNotice?.registerConversionFulfiller((ids) => this.fulfilConvertedPromotions(ids));
    balanceSettlement?.register((submissionId) => this.settleBalanceBeforeRefund(submissionId));
  }

  /**
   * A form may be given a price only by an entity that may collect now (`mayCollect`, owner
   * 2026-11-02): an association, or a list through an approved payment delegation - never an
   * institution. A list without one is refused `LIST_DELEGATE_REQUIRED`. Judged on the MERGED form - what the edit leaves, stored fields included - so
   * every way to charge counts: the base price, the payment switch, a grid cell and a choice
   * option's supplement (`chargesMoney`).
   *
   * A form that already charges stays editable while its PRICE is left as it is, and may always be
   * made free; a write that makes a charging form out of a free one, or moves the price of one that
   * charges, is refused. `priceFingerprint` is the comparison - key-order-insensitive, because the
   * stored jsonb reorders a grid's keys and the client sends them in another order. Nothing here
   * rewrites a stored price.
   */
  private async assertKindMayPrice(
    input: CreateFormDto,
    associationId: string | null | undefined,
    stored?: Form
  ): Promise<void> {
    if (!associationId) return;
    const merged = stored
      ? ({
          ...input,
          items: input.items ?? stored.items,
          basePrice: input.basePrice ?? stored.basePrice,
          requiresPayment: input.requiresPayment ?? stored.requiresPayment,
          priceMatrix: input.priceMatrix !== undefined ? input.priceMatrix : stored.priceMatrix,
        } as CreateFormDto)
      : input;
    if (!chargesMoney(merged)) return;
    if (stored && chargesMoney(stored as unknown as CreateFormDto)) {
      if (priceFingerprint(merged) === priceFingerprint(stored as unknown as CreateFormDto)) return;
    }
    const subject = await this.associationsService.collectionSubjectOf(associationId);
    if (subject) assertMayCollect(this.logger, subject, 'form price');
  }

  /**
   * Whether a PAID form's respondents can pay it NOW (`payment-offer.ts`, owner 2026-11-08): cash is
   * accepted, or online is accepted and the association can collect online. What a form owes before
   * it is answerable - at its publication, at a creation published at once (a client before
   * drafts), and at every edit of a published form. Readiness is READ (`canTakePaymentsNow`), and
   * only when cash does not already answer, so the refusal is ONE typed code the editor words
   * whatever the cause underneath (not activated, blocked, payments switched off on the platform).
   */
  private async assertRespondentsCanPay(
    form: CreateFormDto,
    associationId: string | null | undefined,
    what: string
  ): Promise<void> {
    const id = associationId?.trim() || undefined;
    if (!chargesMoney(form)) return;
    // A PERSONAL paid form collects through the platform's own account: no association readiness
    // to ask, but it still needs a way to be paid (online, or cash) like any other paid form.
    const code = await publishPaymentRefusal(form, () =>
      id ? this.associationsService.canTakePaymentsNow(id) : Promise.resolve(true)
    );
    if (!code) return;
    this.logger.log(`[FORMS] ${what} refused: ${code} (association ${id?.slice(0, 8) ?? 'none'})`);
    if (code === FORM_NO_PAYMENT_METHOD) {
      throw new BadRequestException({
        statusCode: 400,
        code,
        message: 'A paid form must accept online payment, cash, or both.',
      });
    }
    throw new ConflictException({
      statusCode: 409,
      code,
      message:
        'This association cannot receive online payments yet: accept cash, or wait for its setup.',
    });
  }

  /**
   * The collection rules of a form about to be answerable, together: the association may collect at
   * all (`assertKindMayPrice`) and its respondents can pay now (`assertRespondentsCanPay`). `stored`
   * is the published form an edit changes, so an unchanged price is not re-judged on its kind.
   */
  private async assertMayCollectNow(
    form: CreateFormDto,
    associationId: string | null | undefined,
    what: string,
    stored?: Form
  ): Promise<void> {
    const id = associationId?.trim() || undefined;
    await this.assertKindMayPrice(form, id, stored);
    await this.assertRespondentsCanPay(form, id, what);
  }

  /**
   * Refuses a form whose options rule each other out, by the ONE rule the editor also reads
   * (`formConfigConflicts`, `form-option-rules.ts`): the pairs (anonymous with a payment, a grant
   * or a file; public with a restricted audience, a grant or a file), then a public grid that
   * leaves a guest no price. The refusal carries the conflict's CODE, so the screen names the cause
   * without reading the sentence. Judged on the form as it WILL be saved - the caller merges an
   * edit onto the stored form - so the order the options were switched on cannot matter.
   *
   * A grid on promo, formation or cotisation is NOT refused on a public form: a guest has none of
   * them, lands in the "everyone else" group of each (`PricingFactsService.build` with no user)
   * and pays that tier (owner, 2026-11-06).
   */
  private assertFormOptionsCoherent(
    input: CreateFormDto & { anonymous?: boolean },
    stored?: CreateFormDto & { anonymous?: boolean }
  ): void {
    const judge = (form: CreateFormDto & { anonymous?: boolean }): FormSaveConflict[] => [
      ...formConfigConflicts(
        formOptionStateOf(form),
        form.priceMatrix as PriceMatrix | null | undefined
      ),
      // A guest's name or e-mail kept with the answer is the identity an anonymous form promised
      // not to keep (`guest-identity.ts`). Judged here, beside the pairs, on the form as it WILL
      // be saved - the guest fields an edit sends, else the stored ones (`effective`).
      ...(form.anonymous === true && askedGuestFields(form.guestFields).length > 0
        ? [FORM_ANONYMOUS_GUEST_IDENTITY]
        : []),
    ];
    // An EDIT answers for what it introduces, never for what the form already was: a form stored
    // before a rule (an anonymous one whose option still carries a supplement, which `submit`
    // refuses to charge) must stay editable - a title, a closing date - or its manager could never
    // save it again. A conflict already stored is not the edit's; adding a conflicting option to a
    // form that has none stays refused.
    const alreadyStored = new Set<FormSaveConflict>(stored ? judge(stored) : []);
    const conflicts = judge(input).filter((code) => !alreadyStored.has(code));
    if (conflicts.length === 0) return;
    const [code] = conflicts;
    this.logger.log(
      `[FORMS] save refused: options conflict code=${code} all=${conflicts.join(',')}`
    );
    throw formRefusal(code, FORM_CONFLICT_MESSAGE[code]);
  }

  /**
   * Refuses a form that asks for a file AND restricts who may submit by an ANSWER. The file is
   * uploaded before the answer exists, and the upload is judged on the same `submitCondition`
   * (`assertMayUploadAnswerFile`) - with no answers yet, an `answer` criterion matches nobody, so
   * every upload would be a 403. Refused where it is chosen rather than shipped as a form nobody can
   * fill. A profile criterion (promo, formation, cotisation) is known at upload and stays allowed.
   */
  private assertFileQuestionConfigValid(input: {
    items?: CreateFormDto['items'];
    submitCondition?: unknown;
  }): void {
    if (!hasFileQuestion(input.items)) return;
    const condition = input.submitCondition as { answer?: unknown } | null | undefined;
    if (condition?.answer != null) {
      throw new BadRequestException(formAreaRefusal('FORM_FILE_WITH_ANSWER_RESTRICTION'));
    }
  }

  /**
   * What a public form needs beyond the option pairs (`assertFormOptionsCoherent`): rules that read
   * a VALUE rather than whether two options are on. A guest CAN pay (decision PP1,
   * `public-paid-forms-chantier.md`) - a base price, option supplements, cash, and a price grid on
   * answers or on promo, formation or cotisation, where a guest pays the "everyone else" tier - so
   * what is refused here is a default that would give a guest a free or endless seat.
   */
  private assertPublicConfigValid(input: CreateFormDto): void {
    if (input.isPublic !== true) return;
    // A charging grid whose cell a GUEST lands in is FREE - a priced question left empty, hidden,
    // or answered with an ungrouped option, or the "everyone else" tier of a profile criterion -
    // would hand a guest a free seat by default, with none of the paid path's limits. The manager
    // prices it or marks it unavailable.
    const freeCells = freeFallbackCells(
      input.priceMatrix as PriceMatrix | null | undefined,
      (input.items ?? []) as PricedItem[]
    );
    if (freeCells.length > 0) {
      this.logger.log(`[FORMS] save refused: public form, free guest cell "${freeCells[0]}"`);
      throw new BadRequestException(
        formAreaRefusal(
          'FORM_PUBLIC_FREE_CELL',
          'A public form that charges cannot leave its "everyone else" price at 0: a guest who skips ' +
            `or hides a priced question would answer for free (cell "${freeCells[0]}"). Price it or ` +
            'mark it unavailable.'
        )
      );
    }
    // A guest's cash answer holds its seat - and its place under the visitor's ceiling of waiting
    // answers (WP-P3) - until it is validated or its deadline passes. With no deadline it would
    // hold both for ever, and three of them from one shared network would shut that network out.
    // A free form never reaches cash (`submit` offers it only on a total above 0), so a cash flag
    // left over from when it charged - the editor stops sending it once payment is off - is not read.
    if (
      input.allowCashPayment === true &&
      input.cashPaymentExpiryDays == null &&
      chargesMoney(input)
    ) {
      throw new BadRequestException(formAreaRefusal('FORM_PUBLIC_CASH_DEADLINE_REQUIRED'));
    }
    // Not a conflict between two options: the editor switches several answers on WITH the public
    // link, since a guest cannot be recognised a second time.
    if (input.allowMultipleSubmissions !== true) {
      throw new BadRequestException(formAreaRefusal('FORM_PUBLIC_MULTIPLE_ANSWERS_REQUIRED'));
    }
  }

  /**
   * Rejects a cotisation configuration the grant path could never honour. Every branch here is a
   * setting that would look saved in the admin screen and then quietly do nothing, so each one is
   * refused at the moment it is chosen rather than discovered by a member who is not one.
   *
   * A tier is validated against the association's own membership products, exactly as
   * `grantCotisant` does - including the base-tier trap, where an association that dropped its
   * un-suffixed product has no base tag for `null` to mean.
   */
  private async assertCotisationConfigValid(
    input: CreateFormDto,
    caller: { userId: string; isGlobalAdmin: boolean }
  ): Promise<void> {
    const wantsGrant = input.grantsCotisation === true;
    const assocId = input.associationId?.trim();

    const itemConditions = (input.items ?? []).filter((item: any) => item.showIf != null);
    const hasCriteria =
      input.priceMatrix != null || input.submitCondition != null || itemConditions.length > 0;
    if (!wantsGrant && !hasCriteria) return;

    // Fetched once and handed down, because every cotisation criterion needs it - but only when
    // something asks for one. A plain paid form still pays for no catalogue lookup and still works
    // on an association that has no cotisation at all.
    const tiers = assocId ? await this.userTagService.listCotisationTiers(assocId) : [];
    const ctx = criteriaContextFor(tiers, input.items ?? [], await loadGrid(this.formRepo.manager));

    // Validated even when nothing is granted: a grid and a submit condition are not cotisation
    // settings, and refusing them only when a cotisation is involved would let an incomplete grid
    // through on every other form.
    const matrix = input.priceMatrix == null ? null : parsePriceMatrix(input.priceMatrix, ctx);
    if (matrix && !assocId && matrix.dimensions.some((d) => d.kind === 'cotisation')) {
      throw new BadRequestException(formAreaRefusal('FORM_COTISATION_PRICE_NEEDS_ASSOCIATION'));
    }
    if (input.submitCondition != null) {
      parseAudienceCondition(input.submitCondition, ctx, 'submitCondition');
    }
    for (const item of itemConditions) {
      parseAudienceCondition((item as any).showIf, ctx, `items[${(item as any).id ?? '?'}].showIf`);
    }

    if (!wantsGrant) return;

    if (!assocId) {
      throw new BadRequestException(formAreaRefusal('FORM_COTISATION_GRANT_NEEDS_ASSOCIATION'));
    }

    // A form that grants a cotisation on payment does exactly what the manual roster add does, so
    // it demands the same right. Creating a form needs only MEMBERSHIP of the association, and
    // without this check any member could mint cotisants of their own association through a form -
    // a side door around MANAGE_MEMBERS. Pricing is not gated: a price grants nothing.
    const mayGrant = await this.associationsService.mayAct(
      caller.userId,
      assocId,
      AssociationPermissionFlag.MANAGE_MEMBERS,
      { isGlobalAdmin: caller.isGlobalAdmin }
    );
    if (!mayGrant) {
      this.logger.warn(
        `[UserTag] refused a cotisation-granting form: user=${caller.userId.slice(0, 8)} lacks ` +
          `MANAGE_MEMBERS on assoc=${assocId.slice(0, 8)}`
      );
      throw new ForbiddenException(formAreaRefusal('FORM_COTISATION_GRANT_FORBIDDEN'));
    }
    // The grant only ever runs from `markPaid` or the cash validation, and neither is reached by a
    // submission whose total is zero (it is stored `free`). A grant on a form that charges nothing
    // is therefore not a policy we dislike - it is a setting that cannot fire.
    if (input.requiresPayment !== true) {
      throw new BadRequestException(formAreaRefusal('FORM_COTISATION_GRANT_NEEDS_PAYMENT'));
    }

    if (tiers.length === 0) {
      throw new BadRequestException(formAreaRefusal('FORM_COTISATION_GRANT_NOT_ENABLED'));
    }
    const tier = input.cotisationVariantKey?.trim() || null;
    if (!tiers.some((t) => t.variantKey === tier)) {
      throw new BadRequestException(
        formAreaRefusal(
          'FORM_COTISATION_TIER_INVALID',
          tier
            ? `Unknown cotisation tier "${tier}" for this association.`
            : 'This association has no base tier - a tier must be chosen.'
        )
      );
    }
  }

  /**
   * The questions of a form about to be saved, with every priced grid judged and normalised
   * (`normaliseProductGridItems`, coded `PRODUCT_GRID_*` refusals). Judged on the form as it WILL be
   * saved: an edit that only opens the public link, or switches payment off, is judged against the
   * stored grids too. The association's cotisation tiers are fetched only when a grid prices on one.
   */
  private async normalisedProductGrids<T extends { type?: string }>(
    items: readonly T[] | null | undefined,
    form: ProductGridFormContext
  ): Promise<T[]> {
    const list = [...(items ?? [])];
    const tiers =
      form.associationId && productGridsNameCotisation(list)
        ? await this.userTagService.listCotisationTiers(form.associationId)
        : [];
    const normalised = normaliseProductGridItems(
      list,
      criteriaContextFor(
        tiers,
        [],
        productGridItems(list).length > 0 ? await loadGrid(this.formRepo.manager) : NO_GRID
      ),
      form
    );
    const grids = productGridItems(normalised);
    if (grids.length > 0) {
      const required = grids.filter((g) => (g as { required?: unknown }).required === true).length;
      this.logger.debug(
        `[FORMS] save: ${grids.length} product grid(s) judged and normalised, ${required} required`
      );
    }
    return normalised;
  }

  /**
   * The facts a form's criteria are evaluated against, fetching only what the form actually asks
   * for. A form with no profile criterion never reaches core-service.
   */
  private async factsFor(
    form: Form,
    userId: string | undefined,
    answers: Record<string, string[]> = {}
  ): Promise<PricingFacts> {
    const conditions: (AudienceCondition | null)[] = [
      form.submitCondition,
      ...(form.items ?? []).map((item: any) => normaliseCondition(item)),
    ];
    const needProfile =
      dimensionsNeedProfile(form.priceMatrix?.dimensions ?? []) ||
      conditions.some(needsProfile) ||
      productGridsNeedProfile(form.items);
    return this.pricingFacts.build({
      userId,
      associationId: form.associationId,
      answers,
      needProfile,
      anonymous: form.anonymous === true,
    });
  }

  /** Refuses a submitter the form is not open to. Enforced here, not only by hiding the form. */
  private assertMaySubmit(form: Form, facts: PricingFacts): void {
    const code = submitRefusalCode(form.submitCondition, facts);
    if (code === null) return;
    this.logger.debug(`[FORMS] submit refused by audience condition ${formTag(form)} code=${code}`);
    throw new ForbiddenException({
      statusCode: 403,
      code,
      message:
        code === FORM_COTISATION_HELD
          ? 'This form is for people who do not hold this cotisation, and you already hold it.'
          : 'This form is not open to you.',
    });
  }

  /**
   * Refuses an upload for a FILE question to a member the form is not open to - the same audience
   * rule `submit` applies, judged BEFORE the bytes are stored, so a member who may not answer cannot
   * park files on the form either. Visibility of the question itself (`showIf`) is not judged here:
   * it may depend on answers not given yet, and `submit` re-reads the whole answer anyway.
   */
  async assertMayUploadAnswerFile(formId: string, userId: string): Promise<void> {
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!form.submitCondition) return;
    this.assertMaySubmit(form, await this.factsFor(form, userId));
  }

  /** Creates a form and assigns stable IDs to all items and options that lack them. */
  async create(input: CreateFormDto, isGlobalAdmin = false) {
    // A client-minted key makes the create idempotent: a retry whose first answer was lost finds the
    // form it already created, and is handed it unchanged. The key is the OWNER's (unique per
    // owner): nothing another account stored is ever looked up, so it answers no existence question.
    const key = input.clientCreateId;
    if (key) {
      const existing = await this.formCreatedWith(input, key);
      if (existing) return existing;
    }
    try {
      return await this.createNew(input, isGlobalAdmin);
    } catch (err) {
      // Two sends of one create raced. The loser meets the winner's row at the insert (the key's
      // unique index), or earlier at the claim of a question image the winner already bound to its
      // form (`QUESTION_IMAGE_NOT_YOURS`): either way the create is DONE, and the stored form is the
      // answer. Any other failure is the create's own.
      if (key && (violatesUniqueIndex(err, FORMS_OWNER_CLIENT_CREATE_ID) || isImageNotYours(err))) {
        const existing = await this.formCreatedWith(input, key);
        if (existing) return existing;
      }
      throw err;
    }
  }

  /**
   * The form `input.ownerId`'s create keyed `clientCreateId` already stored, or `null`. A repeat
   * must be the SAME create: one naming another association is refused (`FORM_CREATE_KEY_REUSED`)
   * rather than answered a form the caller did not ask for; one whose form was archived since is
   * refused gone (`FORM_CREATE_KEY_GONE`), never answered a form no respondent can reach.
   */
  private async formCreatedWith(
    input: CreateFormDto,
    clientCreateId: string
  ): Promise<Form | null> {
    const existing = await this.formRepo.findOne({
      where: { ownerId: input.ownerId!, clientCreateId },
    });
    if (!existing) return null;
    const key = clientCreateId.slice(0, 8);
    if ((existing.associationId ?? null) !== (input.associationId?.trim() || null)) {
      this.logger.log(
        `[FORMS] create ${key} repeated for another association than form ${existing.id.slice(0, 8)}'s: refused`
      );
      throw new ConflictException({
        statusCode: 409,
        code: FORM_CREATE_KEY_REUSED,
        message: 'This create key already made a form for another association.',
        formId: existing.id,
      });
    }
    if (existing.deletedAt) {
      this.logger.log(
        `[FORMS] create ${key} repeated: form ${existing.id.slice(0, 8)} is archived`
      );
      throw new GoneException({
        statusCode: 410,
        code: FORM_CREATE_KEY_GONE,
        message: 'The form this create made was deleted.',
      });
    }
    this.logger.log(`[FORMS] create ${key} repeated: form ${existing.id.slice(0, 8)} answered`);
    return existing;
  }

  private async createNew(input: CreateFormDto, isGlobalAdmin: boolean) {
    // A form is made AS an association by its own members only: a platform admin seats themselves
    // with MANAGE_FORMS first (owner, 2026-12-24).
    if (input.associationId) {
      await this.assertManagesAssociationForms(input.ownerId!, input.associationId, 'create');
    }
    // A DRAFT is asked for by a client that publishes separately; a client that predates drafts
    // sends nothing and its form is published at once, as it always was (`form-status.ts`).
    const status: FormStatus = input.draft === true ? FORM_DRAFT : FORM_PUBLISHED;
    if (input.draft === undefined) {
      this.logger.log('[FORMS] create without `draft`: a client before drafts, published at once');
    }
    assertUniqueItemIds(input.items);
    assertFormItemsShape(input.items);
    input = {
      ...input,
      items: normaliseAnswerFormats(
        normaliseGuestMenus(normaliseOptionQuotas(normaliseChoiceNotes(input.items)))
      ),
    };
    // A text or image block keeps a block's fields alone, and no question may depend on one.
    input = {
      ...input,
      items: normaliseFormBlocks(input.items, {
        submitCondition: input.submitCondition,
        priceMatrix: input.priceMatrix,
      }),
    };
    this.assertFormOptionsCoherent(input);
    this.assertPublicConfigValid(input);
    assertSeatsAndEarlyBirdConfig(input);
    assertDepositConfig(input);
    assertGuestMenuConfig(input.items, input.priceMatrix as PriceMatrix | null | undefined);
    assertMultipleChoiceGridOneGroup(
      input.priceMatrix as PriceMatrix | null | undefined,
      (input.items ?? []) as PricedItem[]
    );
    this.assertFileQuestionConfigValid(input);
    input = {
      ...input,
      items: await this.normalisedProductGrids(input.items, {
        isPublic: input.isPublic === true,
        requiresPayment: input.requiresPayment === true,
        associationId: input.associationId?.trim() || null,
      }),
    };
    // Whether the association may collect, and collect NOW, is judged at PUBLICATION for a draft
    // (owner, 2026-11-08: a paid form is built before its association's Lydia is ready).
    if (status === FORM_PUBLISHED) {
      await this.assertMayCollectNow(input, input.associationId, 'create');
    }
    await this.assertCotisationConfigValid(input, {
      userId: input.ownerId!,
      isGlobalAdmin,
    });
    const { opensAt: opensAtRaw, closedAt: closedAtRaw, draft: _draft, ...rest } = input;
    assertWindowOrdered(
      opensAtRaw ? new Date(opensAtRaw) : null,
      closedAtRaw ? new Date(closedAtRaw) : null
    );
    const form = this.formRepo.create({
      ...rest,
      status,
      // One stored shape for "asks a guest nothing": null (`guest-identity.ts`).
      guestFields: storedGuestFields(input.guestFields),
      // What a member's answer carries from the account: the sent list, else the two names every
      // named form showed before it was a choice; none on an anonymous form (`respondent-identity.ts`).
      respondentFields: storedRespondentFields(
        input.respondentFields ?? DEFAULT_ACCOUNT_FIELDS,
        input.anonymous === true
      ),
      currency: 'eur',
      opensAt: opensAtRaw ? new Date(opensAtRaw) : null,
      closedAt: closedAtRaw ? new Date(closedAtRaw) : null,
      items: input.items.map((item: any) => ({
        ...item,
        id: item.id || makeId('item'),
        options: item.options?.map((opt: any) => ({
          ...opt,
          id: opt.id || makeId('opt'),
        })),
      })),
    });
    // A question citing an image: the citation is checked and bound in the transaction that stores
    // the form, under each image's lock (`FormItemImagesService`). None cited, nothing to claim.
    // A form tells nobody at its publication (owner, 2026-11-17): only the people who pressed its
    // bell are told, and their row is written by the ask.
    const cites = questionImageIds(form.items).length > 0;
    if (!cites) return this.formRepo.save(form);
    return this.formRepo.manager.transaction(async (m) => {
      const ids = await this.formItemImages.claimForSave(m, form.items, null, input.ownerId!);
      const saved = await m.save(Form, form);
      await this.formItemImages.bindToForm(m, ids, saved.id);
      return saved;
    });
  }

  /**
   * A published form's opening moved: the rows of the people who asked follow it, and a row already
   * told is re-armed when the new opening is still to come (`followOpeningMove`). A form writes no
   * follower row (owner, 2026-11-17), so nothing else is written here.
   */
  private async followFormOpeningMove(
    m: EntityManager,
    form: Pick<Form, 'id' | 'opensAt'>
  ): Promise<void> {
    await followOpeningMove(m, 'form', form.id, form.opensAt ? new Date(form.opensAt) : null);
  }

  /**
   * (B) Moving a PUBLISHED form's opening EARLIER pushes everyone who asked and is not yet told:
   * refused `409 FORM_OPENING_NOTIFIES` naming the count unless the editor confirmed it. Later, or
   * nobody waiting, goes through. Read before the write, in the editing transaction when there is
   * one, so the count is the one the move acts on.
   */
  private async assertEarlierOpeningConfirmed(
    form: Pick<Form, 'id' | 'status' | 'opensAt'>,
    opensAtRaw: string | null | undefined,
    confirmedAskers: number | null,
    db: EntityManager
  ): Promise<void> {
    if (form.status !== FORM_PUBLISHED || !form.opensAt) return;
    const before = new Date(form.opensAt).getTime();
    const after = opensAtRaw ? new Date(opensAtRaw).getTime() : null;
    if (after !== null && after >= before) return;
    const askers = await countUntoldOpenings(db, 'form', form.id);
    if (askers === 0) return;
    if (confirmedAskers === askers) {
      this.logger.log(
        `[FORMS] opening of ${form.id.slice(0, 8)} moved earlier, confirmed: ${askers} asker(s) will be told`
      );
      return;
    }
    this.logger.log(
      `[FORMS] opening of ${form.id.slice(0, 8)} moved earlier refused: ${askers} asker(s) to be told, confirmed ${confirmedAskers ?? 'none'}`
    );
    throw new ConflictException({
      statusCode: 409,
      code: FORM_OPENING_NOTIFIES,
      askers,
      // The wording is the editor's, and it must be true: told right away, or at the new opening.
      immediate: after === null || after <= Date.now(),
      message: 'Moving the opening earlier notifies the people who asked to be told.',
    });
  }

  /**
   * Everything the user may manage, newest first: their own PERSONAL forms, and the forms of
   * associations where they hold MANAGE_FORMS (`managesForm`: an association's form they created
   * is listed only while they may manage it).
   *
   * That second group is the point. `assertFormManager` has always accepted MANAGE_FORMS, so those
   * forms were editable and exportable by API while appearing in no list on any screen - reachable
   * only by someone who already knew the URL.
   *
   * Every row that carries an association also carries its NAME, so the list can say which forms
   * are an association's and which are personal. The id is never what a screen shows.
   */
  async list(ownerId?: string) {
    if (!ownerId) {
      // The unscoped list is the platform admin's: it regulates and rewrites nothing (decision 8).
      return this.withAssociationNames(
        await this.formRepo.find({ where: { deletedAt: IsNull() }, order: { createdAt: 'DESC' } }),
        () => false
      );
    }
    const managedAssociations = await this.associationsService.associationsWhereUserHasFlag(
      ownerId,
      AssociationPermissionFlag.MANAGE_FORMS
    );
    const managedIds = managedAssociations.map((a) => a.id);

    const [owned, viaAssociation] = await Promise.all([
      this.formRepo.find({ where: { ownerId, deletedAt: IsNull() }, order: { createdAt: 'DESC' } }),
      managedIds.length === 0
        ? Promise.resolve([])
        : this.formRepo
            .createQueryBuilder('f')
            .where('"f"."associationId" IN (:...managedIds)', { managedIds })
            .andWhere('"f"."deletedAt" IS NULL')
            .orderBy('"f"."createdAt"', 'DESC')
            .getMany(),
    ]);

    // The two sets overlap - a form you own in an association you administer is in both - so they
    // are merged by id rather than concatenated.
    const byId = new Map<string, Form>();
    // An owned association form whose association does not list them as a manager: asked by the
    // same predicate as `managesForm` (a BDE super-admin's governed association included).
    const ownedElsewhere = [
      ...new Set(
        owned
          .map((f) => f.associationId)
          .filter((id): id is string => !!id && !managedIds.includes(id))
      ),
    ];
    const mayStill =
      ownedElsewhere.length === 0
        ? new Set<string>()
        : await this.associationsService.mayActOnAny(
            ownerId,
            ownedElsewhere,
            AssociationPermissionFlag.MANAGE_FORMS
          );
    for (const form of [...owned, ...viaAssociation]) {
      if (
        form.associationId &&
        !managedIds.includes(form.associationId) &&
        !mayStill.has(form.associationId)
      ) {
        continue;
      }
      byId.set(form.id, form);
    }
    const merged = [...byId.values()].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    // The pencil is the gate's own answer (`rewritesForm`): a personal form's owner, or a MEMBER holding
    // MANAGE_FORMS - asked through the SAME `mayAct` tiers as the gate (the kind's exclusions
    // included, `withoutGoverningBde`), so the pencil never lies; the super-admin tier that listed a
    // form above does not draw it.
    const rewritable = await this.associationsService.mayActOnAny(
      ownerId,
      [...new Set(merged.map((f) => f.associationId).filter((id): id is string => !!id))],
      AssociationPermissionFlag.MANAGE_FORMS,
      { withoutGoverningBde: true }
    );
    return this.withAssociationNames(merged, (f) =>
      f.associationId ? rewritable.has(f.associationId) : f.ownerId === ownerId
    );
  }

  /** The display names of the associations these forms name, by association id. */
  private associationNamesOf(forms: Pick<Form, 'associationId'>[]) {
    return this.associationsService.namesByIds(forms.map((f) => f.associationId).filter(Boolean));
  }

  /**
   * Attaches `associationName` to every form that names an association, and
   * `hasUnpublishedChanges` - whether an unpublished revision holds edits (migration 146): the list
   * marks it, and its "Voir le formulaire" opens the preview of those edits. `canRewrite` is what the
   * reader may rewrite (`rewritesForm`), served so the pencil is drawn apart from the bin.
   */
  private async withAssociationNames(forms: Form[], canRewrite: (form: Form) => boolean) {
    const ids = forms.map((f) => f.id);
    const [names, changed, asked] = await Promise.all([
      this.associationNamesOf(forms),
      formsWithUnpublishedChanges(this.formRepo.manager, ids),
      formsAskedStillOpen(this.formRepo.manager, ids),
    ]);
    return forms.map((form) => ({
      ...form,
      associationName: form.associationId ? (names.get(form.associationId) ?? null) : null,
      hasUnpublishedChanges: changed.has(form.id),
      // The question put to a form left open is still waiting for its answer (`stale-open-forms.ts`).
      staleOpenAsk: asked.has(form.id),
      // Served per reader, never derived by the client: the pencil beside the bin (decision 8).
      canRewrite: canRewrite(form),
      windowState: formWindowState(form),
    }));
  }

  /**
   * Returns a single form by ID with its current submission count and `cotisationDisabled`;
   * `ownerId` only to a manager of the form.
   *
   * A form that does not exist (a deleted one included) is a 404, never `null`: Nest serialises a
   * returned `null` as a `200` with an EMPTY body, which the client could only read as a raw
   * "Empty response from server" - a status code is the answer, an empty success is not.
   */
  async get(id: string, viewer?: { userId: string; isGlobalAdmin: boolean }) {
    const form = await this.formRepo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!form) {
      this.logger.debug(`get: form ${id} not found`);
      throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    }
    const read = await this.readVerdict(form, viewer);
    if (!read.readable) {
      this.logger.debug(
        `get: form ${id.slice(0, 8)} is a draft or of an archived association, not served to a non-manager`
      );
      throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    }
    const submissionCount = await this.countActiveSubmissions(form);
    // A paid form granting a cotisation its association cannot grant (no mode) is not buyable: its
    // submit is refused `COTISATION_DISABLED` (`assertGrantedTierIsARise`, the SAME
    // `cotisationGrantRefusal`), so the read says so rather than offer a payment that cannot open.
    const cotisationDisabled =
      !!form.grantsCotisation &&
      !!form.associationId &&
      !!cotisationGrantRefusal({
        cotisationMode: await this.userTagService.cotisationModeOf(form.associationId),
      });
    const paymentsPaused = await this.paymentsPaused(form);
    // The name too (the SAME lookup as the list): a link-preview card says "Ouvert · <association>".
    const names = await this.associationNamesOf([form]);
    const associationName = form.associationId ? (names.get(form.associationId) ?? null) : null;
    // Who created the form is its managers' to read: a respondent is shown the form, never its
    // creator (an anonymous post's form would otherwise name a candidate author). Asked ONCE: the
    // read verdict already holds the answer where it had to ask it (a draft, an archived association).
    const manages = read.manages ?? (await this.managesFormHere(form, viewer));
    const { ownerId, ...served } = form;
    return {
      ...served,
      // What a member's answer carries from the account - the respondent notice reads it - read
      // as the submit reads it: on an anonymous form the cursus alone, when the organiser ticked
      // it, else none (`respondent-identity.ts`).
      respondentFields: joinedAccountFields(form),
      // What the form asks instead, canonical (the declared fields of an anonymous form included).
      guestFields: askedFields(form.guestFields),
      ...(manages ? { ownerId } : {}),
      submissionCount,
      cotisationDisabled,
      paymentsPaused,
      associationName,
      windowState: formWindowState(form),
    };
  }

  /**
   * What a feed page's attached-form cards draw, for MANY forms in ONE request: the title, the
   * opening date and whether this reader answered - the very answers `get` and `hasSubmission`
   * give, asked through them so no rule is copied. A form the reader may not read (deleted, a draft,
   * an archived association) is OMITTED, the same absence `get` answers with a 404; the caller
   * tells "absent from the answer" from "no answer".
   */
  async summaries(
    ids: readonly string[],
    viewer: { userId: string; isGlobalAdmin: boolean }
  ): Promise<{ id: string; title: string; opensAt: Date | null; hasSubmitted: boolean }[]> {
    const unique = [...new Set(ids)];
    const rows = await mapWithConcurrency(unique, FORM_SUMMARIES_CONCURRENCY, async (id) => {
      try {
        const form = await this.get(id, viewer);
        const check = await this.hasSubmission(id, viewer.userId);
        return {
          id,
          title: form.title,
          opensAt: form.opensAt ?? null,
          hasSubmitted: check.hasSubmitted,
        };
      } catch (e) {
        if (e instanceof NotFoundException) return null;
        throw e;
      }
    });
    this.logger.debug(
      `[FORMS] summaries asked=${unique.length} served=${rows.filter((r) => r).length}`
    );
    return rows.filter((r): r is NonNullable<typeof r> => r !== null);
  }

  /**
   * Whether `viewer` may read form `id` at all - what `get` serves and what the form's agenda link
   * (`GET /forms/:id/calendar-link`) answers by: false for a form that does not exist (a deleted one
   * included), and see {@link readVerdict}.
   */
  async mayRead(id: string, viewer: { userId: string; isGlobalAdmin: boolean }): Promise<boolean> {
    const form = await this.formRepo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!form) return false;
    return (await this.readVerdict(form, viewer)).readable;
  }

  /**
   * A form no respondent may reach - a DRAFT, or one of an ARCHIVED association - is its managers'
   * alone: anyone else is answered what an absent form answers, so the id cannot be probed. Judged
   * by the ONE respondent `where` (`respondentFormWhere`), never a second copy of its clauses.
   * Managers keep reading it, to export.
   *
   * `manages` is the management answer WHERE THE VERDICT HAD TO ASK IT (the form no respondent
   * reaches), and `undefined` where it did not: a caller that needs it too (`get`, for `ownerId`)
   * reuses it instead of asking a second time.
   */
  private async readVerdict(
    form: Form,
    viewer: { userId: string; isGlobalAdmin: boolean } | undefined
  ): Promise<{ readable: boolean; manages?: boolean }> {
    const reachable =
      form.status !== FORM_DRAFT &&
      !!(await this.formRepo.findOne({
        select: { id: true },
        where: respondentFormWhere(form.id),
      }));
    if (reachable) return { readable: true };
    // A draft or an archived association's form is read INSIDE the form (owner, 2026-12-24): the
    // platform admin, unseated, regulates it (close, delete) and does not read it or its creator.
    const manages = await this.managesFormHere(form, viewer);
    return { readable: manages, manages };
  }

  /**
   * A capacity below the seats of a party already WAITING is refused: that party could never fit, and
   * the head of the line blocks everyone behind it, so the line would be stuck for good. The manager
   * promotes or removes that answer first (typed 400 `FORM_SEATS_CONFIG`). RUN UNDER THE FORM'S SEAT
   * LOCK (`lockFormSeats`, taken by the caller): `submit` joins the line under the same lock and
   * re-validates its seats against the form re-read there, so the two cannot interleave.
   */
  private async assertCapacityHoldsWaitingParties(
    manager: EntityManager,
    formId: string,
    capacity: number | null | undefined
  ): Promise<void> {
    if (!capacity) return;
    const seats =
      (await manager.maximum(Submission, 'seats', { formId, paymentStatus: WAITING })) ?? 0;
    if (seats > capacity) {
      this.logger.warn(
        `[WAITLIST] capacity ${capacity} refused on form ${formId.slice(0, 8)}: a waiting answer needs ${seats} seat(s)`
      );
      throw new BadRequestException(
        formAreaRefusal(
          'FORM_SEATS_CONFIG',
          `a waiting answer needs ${seats} seats, more than the capacity ${capacity}`
        )
      );
    }
  }

  /**
   * A paid form's ONLINE payment is PAUSED while it is not offered now (`onlineOffered`,
   * `payment-offer.ts`): its editor took online off (a cash-only form), or its association cannot
   * collect online now (`collectsNow`: a list whose payment delegation was revoked or never
   * accepted, a receiver that lost its Lydia account, an association not set up yet - owner,
   * 2026-11-02 and 2026-11-08). Derived on every read, so online comes back by itself when the
   * association becomes ready; a form that takes cash is answered in cash meanwhile, and the online
   * submit is refused (`assertPaymentsReady`, `FORM_ONLINE_PAYMENT_NOT_OFFERED`). A free form never is.
   */
  private async paymentsPaused(form: Form): Promise<boolean> {
    if (!chargesMoney(form as unknown as CreateFormDto)) return false;
    // A personal paid form collects through the platform: only its editor's choice pauses online.
    const offered = await onlineOffered(form, () =>
      form.associationId
        ? this.associationsService.collectsNow(form.associationId)
        : Promise.resolve(true)
    );
    if (!offered) this.logger.debug(`[Forms] form ${form.id.slice(0, 8)} served paused: payments`);
    return !offered;
  }

  /**
   * The submissions holding a place on the form: answered, paid, or waiting to be - an online
   * `pending` only while it is younger than the hold (`seatHoldingWhere`) - and the anonymous answers
   * waiting for their batch (`anonymous-answer-batches.ts`), which are answers like the others.
   */
  private async countActiveSubmissions(
    form: Pick<Form, 'id' | 'anonymous' | 'maxSubmissions'>,
    exceptUserId?: string | null
  ): Promise<number> {
    // The live "Reserver ma place" holds of the other people are seats taken as well - on a capped
    // form only (an uncapped one holds none), and never an anonymous one (`holdSeat` refuses it).
    if (!form.anonymous) {
      const answers = (await this.submissionRepo.sum('seats', seatHoldingWhere(form.id))) ?? 0;
      return form.maxSubmissions
        ? answers + (await countLiveSeatHolds(this.submissionRepo, form.id, exceptUserId))
        : answers;
    }
    // Both counts from ONE snapshot: a release between two reads would count its batch twice (held
    // in the first, stored in the second) or not at all.
    return this.submissionRepo.manager.transaction('REPEATABLE READ', async (m) => {
      const stored = (await m.sum(Submission, 'seats', seatHoldingWhere(form.id))) ?? 0;
      return stored + (await heldAnswerCount(m, form.id));
    });
  }

  /**
   * Whether a newcomer finds the form full, as its page is told: its free places are no more than
   * the answers waiting. A place free while people wait is THEIRS (the next capacity event promotes
   * them, `waitlist.ts`), never a newcomer's; with nobody waiting it is the plain seat count.
   */
  private async isFormFull(
    form: Pick<Form, 'id' | 'anonymous' | 'maxSubmissions'>,
    holderUserId?: string | null
  ): Promise<boolean> {
    if (!form.maxSubmissions) return false;
    // A person's own hold is their seat: the form is never full to the one who holds it.
    const free = form.maxSubmissions - (await this.countActiveSubmissions(form, holderUserId));
    if (free <= 0) return true;
    // ...and no waiting answer competes for it: the seat the holder sees free IS their hold, which
    // the list was promoted around (`holdSeat` promotes before it holds, every promotion counts the
    // hold as taken). Without this a person who held the last seat read "full" as soon as anybody
    // joined the list behind them, while their submit still took the seat.
    if (holderUserId && !form.anonymous) {
      const held = await this.seatHoldSecondsLeft(form.id, holderUserId);
      if (held !== null) {
        this.logger.debug(
          `[HOLD] ${formTag(form)}: not full to ${holderUserId.slice(0, 8)}, who holds a seat (${held}s left)`
        );
        return false;
      }
    }
    const waiting =
      (await this.submissionRepo.sum('seats', { formId: form.id, paymentStatus: WAITING })) ?? 0;
    return free <= waiting;
  }

  /**
   * Inside an answer's transaction (a submit, an answer edit), BEFORE the form's own lock - the
   * order `AssociationsService.remove` takes, association first - reads the form's association
   * `FOR SHARE` and refuses (404, what `respondentFormWhere` answered before the lock) one ARCHIVED
   * since the first read: the archive and the answer are ordered on the association row, as a shop
   * checkout is (`isAssociationArchived`), so no ANSWER is decided after the archive committed. The
   * payment request of an answer decided before it is issued after the answer's transaction commits,
   * so it may follow the archive - and it settles as any other. A personal form has no association
   * and is never refused here.
   */
  private async assertAssociationLiveUnderLock(
    manager: EntityManager,
    form: Pick<Form, 'id' | 'associationId'>,
    what: string
  ): Promise<void> {
    if (!form.associationId) return;
    if (!(await isAssociationArchived(manager, form.associationId, 'share'))) return;
    this.logger.log(
      `[FORMS] ${what} refused under the lock: form=${form.id.slice(0, 8)} its association was archived`
    );
    throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
  }

  /**
   * What a guest on a public form's link may read: the questions and when it is open, and nothing
   * about who made it or who answered. A form that is not public is reported as absent, so the
   * public route cannot be used to learn which ids exist.
   */
  async getPublic(id: string) {
    const form = await this.formRepo.findOne({ where: respondentFormWhere(id) });
    if (!form?.isPublic) {
      this.logger.debug(`[FORMS] public read refused, not a public form id=${id.slice(0, 8)}`);
      throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    }
    const formFull = await this.isFormFull(form);
    const fullOptions = await fullOptionsOf(this.submissionRepo.manager, form.id, form.items ?? []);
    // The guest's slice of the grid, exactly as a member's is built (`hasSubmission`), from facts
    // that know nobody: every criterion on promo, formation or cotisation resolves to its "everyone
    // else" tier, and what is left is the answer criteria. The page totals from it; `submit`
    // recomputes what is charged, from the same facts.
    const guestSlices = displaySlices(form, await this.factsFor(form, undefined));
    // AN ALLOWLIST, like `submission.projection.ts`: a column added to the form later is not served
    // to anybody holding the link until someone adds it here. The price fields are what the page
    // needs to show a total; nothing names the owner, the association or its payment account.
    return {
      id: form.id,
      title: form.title,
      description: form.description,
      imageUrl: form.imageUrl,
      // A priced grid without its price lists: a guest is told its OWN prices (`productGridPrices`,
      // "everyone else"), never what a cotisant pays.
      items: respondentItems(form.items ?? []),
      opensAt: form.opensAt,
      closedAt: form.closedAt,
      // Judged by the server (`formWindowState`): a guest's phone never compares the two dates itself.
      windowState: formWindowState(form),
      anonymous: form.anonymous,
      // What the page asks a guest about who they are, canonical; [] asks nothing. The declared
      // fields (promo and formation, status, campus) are asked here too (`respondent-identity.ts`).
      guestFields: askedFields(form.guestFields),
      formFull,
      // The limited options with no place left, for the page to grey (`option-quota.ts`).
      fullOptions,
      // Said under a FILE question: how long the file is kept (a guest's file on a public form).
      fileRetentionDays: form.fileRetentionDays,
      basePrice: form.basePrice,
      currency: form.currency,
      allowCashPayment: form.allowCashPayment,
      // The seats an answer may take and the early-bird price, for the page to show and total.
      maxSeatsPerAnswer: form.maxSeatsPerAnswer,
      earlyBirdPercent: form.earlyBirdPercent,
      earlyBirdEndsAt: form.earlyBirdEndsAt,
      // A guest has no cursus: one slice. `cursusSlices` is what a current page totals from;
      // [LEGACY] `pricing` and `productGridPrices` are the same slice, for a page older than D32
      // (legacy-compatibility.md, "the single pricing slice of a fill page").
      cursusSlices: guestSlices,
      pricing: guestSlices[0].pricing,
      productGridPrices: guestSlices[0].productGridPrices,
      paymentsPaused: await this.paymentsPaused(form),
    };
  }

  /**
   * Throws ForbiddenException unless the caller owns the form, or `mayAct` grants them
   * MANAGE_FORMS on the association the form belongs to.
   *
   * There is no third, per-form grant. A form is managed by whoever owns it and by the
   * association's form managers - one axis, set in one place. See `forms.md`.
   * Returns the form so callers can reuse it without a second query.
   */
  async assertFormManager(formId: string, userId: string, isGlobalAdmin: boolean): Promise<Form> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (await managesFormInside(form, { userId }, this.mayActFor)) return form;
    this.logger.log(
      `[FORMS] manage of ${formId.slice(0, 8)} refused: user=${userId.slice(0, 8)} acts inside no form of its own (admin=${isGlobalAdmin})`
    );
    throw new ForbiddenException(formAreaRefusal('FORM_MANAGE_FORBIDDEN'));
  }

  /**
   * The REGULATION gate (close, reopen, keep open, delete - the platform admin's recourse, owner
   * 2026-12-24, decision 3): `managesForm`, which the platform admin passes without membership.
   * Returns the form.
   */
  async assertFormRegulator(formId: string, userId: string, isGlobalAdmin: boolean): Promise<Form> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (await this.managesForm(form, { userId, isGlobalAdmin })) return form;
    throw new ForbiddenException(formAreaRefusal('FORM_MANAGE_FORBIDDEN'));
  }

  /**
   * The ANSWERS gate (read, export, a respondent's file; owner, 2026-12-24, decisions 3 and 5): only
   * the form's own managers (`readsFormAnswers`) - NOT the platform admin, NOT the parent BDE's
   * super-admin, unless they seated themselves with `MANAGE_FORMS`. Typed 403
   * `FORM_MANAGE_FORBIDDEN`, logged. Returns the form.
   */
  async assertFormAnswersReader(
    formId: string,
    userId: string,
    isGlobalAdmin: boolean
  ): Promise<Form> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (await readsFormAnswers(form, { userId }, this.mayActFor)) return form;
    this.logger.log(
      `[FORMS] answers of ${formId.slice(0, 8)} refused: user=${userId.slice(0, 8)} is not one of its managers (admin=${isGlobalAdmin})`
    );
    throw new ForbiddenException(formAreaRefusal('FORM_MANAGE_FORBIDDEN'));
  }

  /**
   * Throws (typed 403 `FORM_REWRITE_OWNER_ONLY`) unless the caller may REWRITE the form
   * (`rewritesForm`): what an edit of its text, questions or images asks, where `assertFormManager`
   * is what regulating it asks (close, delete, read the answers). Returns the form.
   */
  async assertFormRewriter(formId: string, userId: string, isGlobalAdmin: boolean): Promise<Form> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (await rewritesForm(form, { userId }, this.mayActFor)) return form;
    this.logger.log(
      `[FORMS] rewrite of ${formId.slice(0, 8)} refused: user=${userId.slice(0, 8)} is not its organiser's own member (admin=${isGlobalAdmin})`
    );
    throw new ForbiddenException({
      statusCode: 403,
      code: FORM_REWRITE_OWNER_ONLY,
      message:
        "Only the organising association's members allowed to manage its forms, or a personal form's owner, may rewrite a form.",
    });
  }

  /** `mayAct` of the associations service, in the shape the ownership rules take. */
  private readonly mayActFor = (
    userId: string,
    associationId: string,
    flag: AssociationPermissionFlag,
    opts?: { isGlobalAdmin?: boolean; platformAct?: boolean; withoutGoverningBde?: boolean }
  ) => this.associationsService.mayAct(userId, associationId, flag, opts);

  /**
   * Whether `viewer` manages `form`: a global admin; for an ASSOCIATION's form, MANAGE_FORMS on that
   * association (`mayAct`), whoever created it - owner, 2026-11-14: only the members holding "gérer
   * les formulaires" manage an association's forms, so its creator who does not hold it (or no
   * longer does) is not one; for a PERSONAL form, its owner.
   */
  private async managesForm(
    form: Form,
    viewer: { userId: string; isGlobalAdmin: boolean } | undefined
  ): Promise<boolean> {
    return managesForm(form, viewer, (userId, associationId, flag, opts) =>
      this.associationsService.mayAct(userId, associationId, flag, opts)
    );
  }

  /**
   * Whether `viewer` is INSIDE the form (`managesFormInside`): the read of a form no respondent
   * reaches and of its creator (`ownerId`). Seated members and the parent BDE's super-admin, never
   * the platform admin without a seat.
   */
  private async managesFormHere(
    form: Form,
    viewer: { userId: string; isGlobalAdmin: boolean } | undefined
  ): Promise<boolean> {
    return managesFormInside(form, viewer, this.mayActFor);
  }

  /**
   * Refuses (403 `FORM_ASSOCIATION_NOT_YOURS`) unless `userId` manages `associationId`'s forms
   * (MANAGE_FORMS, `mayAct`) - what a create naming it and a draft moved from or to it need.
   */
  private async assertManagesAssociationForms(
    userId: string,
    associationId: string,
    what: string
  ): Promise<void> {
    if (
      await this.associationsService.mayAct(
        userId,
        associationId,
        AssociationPermissionFlag.MANAGE_FORMS
      )
    ) {
      return;
    }
    this.logger.log(
      `[FORMS] ${what} refused: user=${userId.slice(0, 8)} does not manage the forms of ${assocLabel(associationId)}`
    );
    throw new ForbiddenException({
      statusCode: 403,
      code: FORM_ASSOCIATION_NOT_YOURS,
      message: "Only a member allowed to manage this association's forms may create or move one.",
    });
  }

  /**
   * The association `form` belongs to once an edit naming `requested` is saved (owner, 2026-11-09:
   * the autosave must not lock it).
   *
   * - ABSENT (`undefined`) means "leave it": the stored link.
   * - The stored value again (`''` and `null` both mean personal) is no change.
   * - A DRAFT may move - to another association, to none, or from none - when the actor may act for
   *   BOTH sides by the creation rule: a member of the association it leaves AND of the one it joins
   *   (a global admin always). The form taking an association no member of it chose, or leaving one
   *   that keeps no say, is the walk-off the 2026-08-23 decision guarded against; a draft has no
   *   answer, payment, reminder or attachment yet, so nothing else is tied to the link.
   * - A PUBLISHED form may not move (`FORM_ASSOCIATION_FIXED`): its answers, payments and refunds,
   *   cotisations granted, reminders, and the posts and events naming it belong to the association it
   *   was published under. A new form is the way to offer it under another.
   *
   * A refusal is typed and logged, never a silently dropped field.
   */
  private async associationAfterEdit(
    form: Form,
    requested: string | null | undefined,
    userId: string,
    isGlobalAdmin: boolean
  ): Promise<string | null> {
    const stored = form.associationId ?? null;
    if (requested === undefined) return stored;
    const next = requested?.trim() || null;
    if (next === stored) return stored;
    const formLabel = form.id.slice(0, 8);
    const move = `${assocLabel(stored)} -> ${assocLabel(next)}`;
    if (form.status !== FORM_DRAFT) {
      this.logger.log(`[FORMS] edit of ${formLabel} refused: a published form stays put (${move})`);
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_ASSOCIATION_FIXED,
        message:
          'A published form stays with the association it was published under: its answers, ' +
          'payments and reminders belong to it. Create a new form to offer it under another.',
      });
    }
    // The id must name an association, for a global admin too: an id that is no UUID would reach
    // the membership query as a 500, and a well-formed one naming nothing would be stored as is.
    if (
      next &&
      (!UUID_RE.test(next) || !(await this.associationsService.namesByIds([next])).has(next))
    ) {
      this.logger.log(`[FORMS] draft ${formLabel} not moved (${move}): no such association`);
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_ASSOCIATION_UNKNOWN,
        message: 'The association this draft is moved to does not exist.',
      });
    }
    // Both sides ask membership with MANAGE_FORMS, the platform admin included (owner, 2026-12-24).
    for (const side of [stored, next]) {
      if (side) await this.assertManagesAssociationForms(userId, side, `move of ${formLabel}`);
    }
    this.logger.log(
      `[FORMS] draft ${formLabel} moved: association ${move} by user=${userId.slice(0, 8)}${isGlobalAdmin ? ' (global admin)' : ''}`
    );
    return next;
  }

  /**
   * DUPLICATES a form (owner, 2026-11-30): a DRAFT copy of its questions, prices, grid and settings,
   * for the caller, in the same association - no answer, payment, seat, date or banner (`forms.md`).
   * Gated by `assertFormManager` (whoever may edit the original), then judged by the create's own
   * rules (`create`): a form that is no longer valid is refused, never cloned silently. The source is
   * the editor's unpublished revision when it holds one (a draft's work lives there), else the form
   * as stored. Each question image is COPIED to an asset of its own: `form_item_images` allows a form
   * to cite only an image bound to it, so a shared blob could not be kept by the copy's next save.
   * `dto.clientCreateId` makes it idempotent, as a create. Returns `{ id }`.
   */
  async duplicate(
    formId: string,
    dto: DuplicateFormDto,
    userId: string,
    isGlobalAdmin: boolean,
    authorization: string | undefined
  ): Promise<{ id: string }> {
    const label = formId.slice(0, 8);
    this.logger.log(`[FORMS] duplicate ${label} asked by user=${userId.slice(0, 8)}`);
    const form = await this.assertFormManager(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const revision = await readFormDraft(this.formRepo.manager, formId);
    const source = revision.document
      ? ((await this.validatedRevision(revision.document)) as unknown as Record<string, unknown>)
      : inputFromForm(form);
    this.logger.log(
      `[FORMS] duplicate ${label}: copying ${revision.document ? 'its unpublished revision' : 'the stored form'}`
    );
    const input = duplicateInput(source, {
      title: dto.title,
      ownerId: userId,
      // A revision may have moved a draft to another association (or to none): the copy follows what
      // the manager sees. An empty or blank id is none, as the create reads it.
      associationId: trimmedOrNull(
        'associationId' in source ? source.associationId : form.associationId
      ),
      clientCreateId: dto.clientCreateId,
    });
    // A repeat of a duplicate already made answers it, before any image is copied again.
    if (dto.clientCreateId) {
      const existing = await this.formCreatedWith(input, dto.clientCreateId);
      if (existing) return { id: existing.id };
    }
    const copied = await this.copyQuestionImages(
      input.items,
      source.items as { id?: string }[],
      userId,
      authorization,
      label
    );
    try {
      const created = await this.create({ ...input, items: copied.items }, isGlobalAdmin);
      this.logger.log(`[FORMS] duplicate ${label} made draft ${created.id.slice(0, 8)}`);
      // Two requests sharing a key both copied: the loser's create answers the WINNER's form, which
      // cites the winner's copies, so the loser's are cited by nobody. Release what the answered form
      // does not cite (a release re-reads the citations under the image's lock, so it never takes
      // a copy a form cites).
      const cited = new Set(questionImageIds(created.items));
      const stray = copied.ids.filter((id) => !cited.has(id));
      if (stray.length > 0) {
        this.logger.warn(
          `[FORMS] duplicate ${label}: ${stray.length} image copy(ies) not cited by draft ${created.id.slice(0, 8)} (a concurrent request with the same key won) - released`
        );
        await this.formItemImages.releaseUncited(stray, 'duplicate lost a race to its own key');
      }
      return { id: created.id };
    } catch (err) {
      this.logger.warn(
        `[FORMS] duplicate ${label} refused after ${copied.ids.length} image copy(ies): ${err instanceof Error ? err.message : String(err)}`
      );
      await this.formItemImages.releaseUncited(copied.ids, 'duplicate refused');
      throw err;
    }
  }

  /**
   * `items` with every question image replaced by a copy of its own (one per distinct image, shared
   * by the questions that cite it), recorded unbound for `userId` so the create binds it. A failure
   * on any image deletes the copies already made and refuses the whole duplicate (503): a copy that
   * silently lost a picture is the quiet failure a manager finds a day late.
   */
  private async copyQuestionImages<T>(
    items: T[],
    originals: { id?: string }[],
    userId: string,
    authorization: string | undefined,
    label: string
  ): Promise<{ items: T[]; ids: string[] }> {
    const sources = questionImageIds(items);
    if (sources.length === 0) return { items, ids: [] };
    if (!authorization?.startsWith('Bearer ')) {
      throw new BadRequestException(formAreaRefusal('FORM_AUTHORIZATION_HEADER_MISSING'));
    }
    const copies = new Map<string, string>();
    try {
      for (const sourceId of sources) {
        const file = await this.formItemImages.fetchPublic(sourceId);
        const mediaId = await this.associationsService.uploadPublicImage(
          file,
          authorization,
          'content'
        );
        try {
          await this.formItemImages.record(mediaId, null, userId);
        } catch (err) {
          await this.formItemImages.deleteUnrecorded(mediaId);
          throw err;
        }
        copies.set(sourceId, mediaId);
      }
    } catch (err) {
      this.logger.error(
        `[FORMS] duplicate ${label}: image copy ${copies.size + 1}/${sources.length} failed, ${copies.size} already made are released: ${err instanceof Error ? err.message : String(err)}`
      );
      await this.formItemImages.releaseUncited([...copies.values()], 'duplicate image copy failed');
      if (err instanceof QuestionImageUnavailableError) {
        const at = items.findIndex(
          (i) => questionImageId((i as { imageUrl?: unknown } | null)?.imageUrl) === err.mediaId
        );
        // The ORIGINAL's id (the copy's is new): the page finds the question in the form it listed.
        const question = originals[at] as { id?: string; label?: string } | undefined;
        throw new UnprocessableEntityException({
          statusCode: 422,
          code: FORM_DUPLICATE_IMAGE_UNAVAILABLE,
          message: `The image of question "${question?.label ?? '?'}" is gone, is not an image or is too large to copy; nothing was duplicated.`,
          itemId: question?.id,
        });
      }
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: FORM_DUPLICATE_IMAGE_COPY_FAILED,
        message: 'A question image could not be copied; nothing was duplicated. Try again.',
      });
    }
    const moved = items.map((item) => {
      const sourceId = questionImageId((item as { imageUrl?: unknown } | null)?.imageUrl);
      const target = sourceId ? copies.get(sourceId) : undefined;
      return target ? ({ ...(item as object), imageUrl: questionImageUrl(target) } as T) : item;
    });
    return { items: moved, ids: [...copies.values()] };
  }

  /**
   * Updates a form's metadata and items. Gated by `assertFormRewriter` (the organiser's own members, never a regulator).
   *
   * `inTransaction`: the caller's transaction, which this edit's write joins - publishing an
   * unpublished revision applies it and empties the revision as ONE commit (`publishChanges`). The
   * caller then owns releasing the question images the edit dropped, after its commit.
   */
  async update(
    formId: string,
    input: CreateFormDto,
    userId: string,
    isGlobalAdmin: boolean,
    inTransaction?: EntityManager,
    confirmedAskers: number | null = null
  ) {
    const form = await this.assertFormRewriter(formId, userId, isGlobalAdmin);

    // Publishing is its own route, and a published form never goes back to draft: a status sent
    // with an edit is refused rather than ignored (a dropped field is a save that did something else).
    if (input.draft !== undefined) {
      this.logger.log(`[FORMS] edit of ${formId.slice(0, 8)} refused: it carried \`draft\``);
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_DRAFT_FLAG_ON_EDIT,
        message: 'A form is published through POST /forms/:id/draft/publish, never by an edit.',
      });
    }
    // The create's idempotency key is the create's alone: an edit sending one is refused rather
    // than written over the stored key (a dropped field is a save that did something else).
    if (input.clientCreateId !== undefined) {
      this.logger.log(`[FORMS] edit of ${formId.slice(0, 8)} refused: it carried a create key`);
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_CREATE_KEY_ON_EDIT,
        message: 'clientCreateId is sent with a create only.',
      });
    }

    // The association the form WILL belong to: a DRAFT may move, a published form may not
    // (`associationAfterEdit`). Every rule below reads this one, never the stored link.
    const associationId = await this.associationAfterEdit(
      form,
      input.associationId,
      userId,
      isGlobalAdmin
    );

    // ANONYMITY IS FIXED AT PUBLICATION for the same reason the association link is: turning it on
    // would promise anonymity to answers already stored with a name, and turning it off would
    // quietly start naming people who were told they were not. A present, different value is
    // refused; an absent one means "leave it". A DRAFT has no answer and has promised nothing yet,
    // so its builder may still change it (owner, 2026-11-08: a draft is saved as it is typed).
    const isDraft = form.status === FORM_DRAFT;
    const anonymous = isDraft ? (input.anonymous ?? form.anonymous) : form.anonymous;
    if (!isDraft && input.anonymous !== undefined && input.anonymous !== form.anonymous) {
      throw new BadRequestException(formAreaRefusal('FORM_ANONYMITY_LOCKED'));
    }
    // A choice question's comment and "Autre" mark are normalised BEFORE anything reads the list
    // (`choice-notes.ts`); an absent list keeps the stored one untouched.
    if (input.items !== undefined) {
      input = {
        ...input,
        items: normaliseAnswerFormats(
          normaliseGuestMenus(normaliseOptionQuotas(normaliseChoiceNotes(input.items)))
        ),
      };
    }
    // Only the questions this edit SENDS are judged, against the stored ones: a duplicate already
    // stored never blocks an edit that leaves the questions' ids as they are.
    if (input.items !== undefined) {
      assertUniqueItemIds(input.items, form.items);
      assertFormItemsShape(input.items);
      // A text or image block keeps a block's fields alone, and no question may depend on one.
      // The condition and grid the form WILL hold: the sent ones, else the stored ones.
      input = {
        ...input,
        items: normaliseFormBlocks(input.items, {
          submitCondition:
            input.submitCondition !== undefined ? input.submitCondition : form.submitCondition,
          priceMatrix: input.priceMatrix !== undefined ? input.priceMatrix : form.priceMatrix,
        }),
      };
    }
    // The questions the form WILL have: an absent list keeps the stored one, file questions included.
    const items = input.items ?? form.items;
    // The form as this edit WILL save it: an absent field keeps the stored value, for every field a
    // rule reads, or an edit sending only `isPublic: true` would publish a stored cotisation grant or
    // an audience restriction nobody re-checked - and a rule judged on the edit alone would depend on
    // which switch the manager touched last. Anonymity is the stored value: it is fixed above.
    // Unlike anonymity, a link can be opened or withdrawn at any time: it promises nothing about the
    // answers already stored.
    // WHAT THE FORM WILL JOIN from the account: the sent list; else the stored one - EXCEPT when the
    // draft's anonymity changes in this save, which must not carry a join nobody ticked for the new
    // kind of form (a named draft's cursus would join an anonymous form unseen): `[]`.
    const anonymityChanged = anonymous !== (form.anonymous === true);
    const respondentFieldsAfter =
      input.respondentFields ?? (anonymityChanged ? [] : form.respondentFields);
    if (input.respondentFields === undefined && anonymityChanged) {
      this.logger.log(
        `[FORMS] edit of ${formId.slice(0, 8)} changes anonymity without respondentFields: the join is cleared`
      );
    }
    const effective = {
      ...input,
      items,
      anonymous,
      respondentFields: respondentFieldsAfter,
      // The guest fields the form WILL ask: the sent list, else the stored one.
      guestFields: input.guestFields ?? form.guestFields,
      isPublic: input.isPublic ?? form.isPublic,
      grantsCotisation: input.grantsCotisation ?? form.grantsCotisation,
      priceMatrix: input.priceMatrix !== undefined ? input.priceMatrix : form.priceMatrix,
      submitCondition:
        input.submitCondition !== undefined ? input.submitCondition : form.submitCondition,
      allowMultipleSubmissions: input.allowMultipleSubmissions ?? form.allowMultipleSubmissions,
      allowAnswerEdit: input.allowAnswerEdit ?? form.allowAnswerEdit,
      allowCashPayment: input.allowCashPayment ?? form.allowCashPayment,
      allowOnlinePayment: input.allowOnlinePayment ?? form.allowOnlinePayment,
      // `!== undefined`, not `??`: an explicit null CLEARS the deadline when the form is saved, so
      // the check must see the null, not the stored value it is about to replace.
      cashPaymentExpiryDays:
        input.cashPaymentExpiryDays !== undefined
          ? input.cashPaymentExpiryDays
          : (form.cashPaymentExpiryDays ?? undefined),
      requiresPayment: input.requiresPayment ?? form.requiresPayment,
      basePrice: input.basePrice ?? form.basePrice,
      // Seats and the early-bird, as the form WILL be saved (`!== undefined`: an explicit null clears).
      maxSeatsPerAnswer: input.maxSeatsPerAnswer ?? form.maxSeatsPerAnswer,
      maxSubmissions:
        input.maxSubmissions !== undefined ? input.maxSubmissions : form.maxSubmissions,
      earlyBirdEndsAt:
        input.earlyBirdEndsAt !== undefined ? input.earlyBirdEndsAt : form.earlyBirdEndsAt,
      earlyBirdPercent:
        input.earlyBirdPercent !== undefined ? input.earlyBirdPercent : form.earlyBirdPercent,
      // The deposit plan, as the form WILL be saved (`!== undefined`: an explicit null clears it).
      depositCents: input.depositCents !== undefined ? input.depositCents : form.depositCents,
      balanceDueAt: input.balanceDueAt !== undefined ? input.balanceDueAt : form.balanceDueAt,
      associationId: input.associationId ?? form.associationId,
    } as CreateFormDto & { anonymous: boolean };
    assertSeatsAndEarlyBirdConfig(effective);
    assertDepositConfig(effective);
    assertGuestMenuConfig(items, effective.priceMatrix as PriceMatrix | null | undefined);
    this.assertFormOptionsCoherent(effective, form as unknown as CreateFormDto);
    this.assertPublicConfigValid(effective);
    const keptSplits = assertMultipleChoiceGridOneGroup(
      effective.priceMatrix as PriceMatrix | null | undefined,
      (items ?? []) as PricedItem[],
      {
        matrix: form.priceMatrix as PriceMatrix | null | undefined,
        items: (form.items ?? []) as PricedItem[],
      }
    );
    if (keptSplits.length > 0) {
      // A grid saved before the rule, left as it was: saved, and counted - its price still depends
      // on the groups' order until its organiser reworks that criterion.
      this.logger.warn(
        `[FORM_GRID_SPLIT] form ${formId} saved with a stored multiple-choice split left unchanged (questions ${keptSplits.join(', ')})`
      );
    }
    // An absent condition keeps the stored one, which still meets the questions sent now.
    this.assertFileQuestionConfigValid({
      items,
      submitCondition:
        input.submitCondition !== undefined ? input.submitCondition : form.submitCondition,
    });

    // The grids as this edit WILL save them: sent ones are normalised and stored, stored ones are
    // re-judged when only a flag they depend on (public link, payment) moves.
    const gridItems = await this.normalisedProductGrids(items, {
      isPublic: input.isPublic ?? form.isPublic,
      requiresPayment: input.requiresPayment ?? form.requiresPayment,
      associationId,
    });
    if (input.items !== undefined) input = { ...input, items: gridItems };

    // A draft is judged on collecting at its publication; a published form at every edit, on the
    // form as the edit WILL save it (its payment switches included).
    if (form.status !== FORM_DRAFT) {
      await this.assertKindMayPrice(input, associationId, form);
      await this.assertRespondentsCanPay(effective, associationId, 'edit');
    }
    // A MOVED draft is judged on the cotisation settings it carries INTO the new association, the
    // stored ones included: a revision that leaves `grantsCotisation` out keeps the stored grant, and
    // that grant must be re-judged against the new association's tiers and its MANAGE_MEMBERS - or
    // a move would grant the new association's cotisation without its right (review of #3198).
    const moved = associationId !== (form.associationId ?? null);
    const cotisationInput = moved
      ? ({
          ...input,
          items,
          grantsCotisation: input.grantsCotisation ?? form.grantsCotisation,
          cotisationVariantKey:
            input.cotisationVariantKey !== undefined
              ? input.cotisationVariantKey
              : form.cotisationVariantKey,
          priceMatrix: input.priceMatrix !== undefined ? input.priceMatrix : form.priceMatrix,
          submitCondition:
            input.submitCondition !== undefined ? input.submitCondition : form.submitCondition,
          requiresPayment: input.requiresPayment ?? form.requiresPayment,
        } as CreateFormDto)
      : input;
    await this.assertCotisationConfigValid(
      { ...cotisationInput, associationId: associationId ?? undefined },
      { userId, isGlobalAdmin }
    );
    const {
      opensAt: opensAtRaw,
      closedAt: closedAtRaw,
      ownerId: _ownerId,
      associationId: _associationId,
      anonymous: _anonymous,
      ...rest
    } = input;
    // The END is the manager's close as much as a date typed here (`setClosed`), and the editor
    // sends it only when the field was touched: absent KEEPS the stored one, so saving an edit never
    // reopens a closed form; `null` clears it.
    const closedAtAfter =
      closedAtRaw === undefined ? form.closedAt : closedAtRaw ? new Date(closedAtRaw) : null;
    assertWindowOrdered(opensAtRaw ? new Date(opensAtRaw) : null, closedAtAfter);
    const closedAtChanged =
      closedAtRaw !== undefined &&
      (closedAtAfter?.getTime() ?? null) !==
        (form.closedAt ? new Date(form.closedAt).getTime() : null);
    await this.assertEarlierOpeningConfirmed(
      form,
      opensAtRaw,
      confirmedAskers,
      inTransaction ?? this.reminderRepo.manager
    );
    const citedBefore = questionImageIds(form.items);
    const opensBefore = form.opensAt ? new Date(form.opensAt).getTime() : null;
    const capacityBefore = form.maxSubmissions;
    if (input.guestFields !== undefined && input.respondentFields === undefined) {
      this.logger.log(
        `[LEGACY] edit of ${formId.slice(0, 8)} sends guestFields without respondentFields: a client ` +
          'older than the account fields, its declared asks kept'
      );
    }
    Object.assign(form, {
      ...rest,
      associationId,
      anonymous,
      // Absent keeps the stored list; a sent one (null and [] included) is stored canonical. A
      // client older than the account fields sends `guestFields` alone: its declared asks are kept.
      ...(input.guestFields !== undefined
        ? {
            guestFields:
              input.respondentFields === undefined
                ? legacyGuestFieldsMerge(input.guestFields, form.guestFields)
                : storedGuestFields(input.guestFields),
          }
        : {}),
      respondentFields: storedRespondentFields(respondentFieldsAfter, anonymous),
      currency: 'eur',
      opensAt: opensAtRaw ? new Date(opensAtRaw) : null,
      closedAt: closedAtAfter,
      // An end moved by the edit closes or reopens the form: the question put to it starts over
      // (`stale-open-forms.ts`).
      ...(closedAtChanged ? { staleAskedAt: null, staleKeptAt: null } : {}),
      items: (input.items ?? form.items).map((item: any) => ({
        ...item,
        id: item.id || makeId('item'),
        options: item.options?.map((opt: any) => ({
          ...opt,
          id: opt.id || makeId('opt'),
        })),
      })),
    });
    const citedAfter = questionImageIds(form.items);
    // THE STATUS IS NEVER WRITTEN BY AN EDIT: `form` was read before the checks above, and a
    // publication landing meanwhile would be written back as `draft` by a whole-entity save.
    // Publishing is its own conditional write; the edit leaves the column alone.
    const { status, ...written } = form;
    // NOR IS AN END THE EDIT DID NOT CARRY: the manager's close (`setClosed`) writes `closedAt` on
    // its own route, and one committing between the read above and this save would be written back
    // as the value read - a closed form silently reopened. Absent, the column is left out of the
    // write (a save leaves an undefined property's column alone); the answer still carries it.
    if (closedAtRaw === undefined) delete (written as Partial<Form>).closedAt;
    const withStatus = <T extends object>(saved: T) => ({
      ...saved,
      status,
      closedAt: form.closedAt,
    });
    // A MOVE was judged on the status read before the checks: a publication committing since would
    // otherwise see its form moved after it went live. Outside a publication (which holds the row
    // already), the write re-reads the status under the row's lock and refuses a form published
    // meanwhile.
    if (moved && !inTransaction) {
      const saved = await this.formRepo.manager.transaction(async (m) => {
        const locked = await m.findOne(Form, {
          where: { id: formId },
          lock: { mode: 'pessimistic_write' },
        });
        if (locked?.status !== FORM_DRAFT) {
          this.logger.log(
            `[FORMS] draft ${formId.slice(0, 8)} not moved: it was published during the edit`
          );
          throw new BadRequestException({
            statusCode: 400,
            code: FORM_ASSOCIATION_FIXED,
            message: 'This form was published during the edit: it stays with its association.',
          });
        }
        if (citedAfter.length > 0) {
          await this.formItemImages.claimForSave(m, form.items, formId, userId);
        }
        return m.save(Form, written as Form);
      });
      const dropped = citedBefore.filter((id) => !citedAfter.includes(id));
      if (dropped.length > 0) await this.formItemImages.releaseUncited(dropped, 'question edited');
      return withStatus(saved);
    }
    // THE OPENING MOVED on a PUBLISHED form (engagement WP-4): its reminders follow it in the
    // transaction that saves it. A draft has no reminder yet - its publication writes them.
    const opensAfter = form.opensAt ? new Date(form.opensAt).getTime() : null;
    const moves = status === FORM_PUBLISHED && opensAfter !== opensBefore;
    // A capacity LOWERED (or set where there was none) is judged against the parties already waiting,
    // UNDER the form's seat lock: `submit` joins the line under the same lock, so a save and a join can
    // never interleave into a waiting party the new capacity could not hold.
    const lowersCapacity =
      status === FORM_PUBLISHED &&
      !!effective.maxSubmissions &&
      (!capacityBefore || effective.maxSubmissions < capacityBefore);
    if (inTransaction) {
      if (lowersCapacity) {
        await lockFormSeats(inTransaction, formId);
        await this.assertCapacityHoldsWaitingParties(
          inTransaction,
          formId,
          effective.maxSubmissions
        );
      }
      if (citedAfter.length > 0) {
        await this.formItemImages.claimForSave(inTransaction, form.items, formId, userId);
      }
      const saved = await inTransaction.save(Form, written as Form);
      if (moves) await this.followFormOpeningMove(inTransaction, form);
      return withStatus(saved);
    }
    // ANY SAVE OF A PUBLISHED FORM PROMOTES while someone waits: the first in line takes every
    // free place IN THE SAVE'S TRANSACTION, under the form's seat lock taken first (`waitlist.ts`),
    // and is told after the commit. Not only a capacity raised or cleared: a payment mode turned
    // back on is what lifts a FROZEN list (`promotionPayable`), and an edit that frees nothing
    // finds no free place and promotes nobody. A capacity freed promotes even when the read below
    // saw nobody waiting: an answer joining the line concurrently does so under the seat lock this
    // save then waits for. A draft holds no answer to promote.
    const promotes =
      status === FORM_PUBLISHED &&
      (capacityFreed(capacityBefore, form.maxSubmissions) ||
        (await this.submissionRepo.count({ where: { formId, paymentStatus: WAITING } })) > 0);
    if (
      citedBefore.length === 0 &&
      citedAfter.length === 0 &&
      !moves &&
      !promotes &&
      !lowersCapacity
    ) {
      return withStatus(await this.formRepo.save(written as Form));
    }
    let promoted: PromotedAnswer[] = [];
    const saved = await this.formRepo.manager.transaction(async (m) => {
      if (promotes || lowersCapacity) await lockFormSeats(m, formId);
      if (lowersCapacity) {
        await this.assertCapacityHoldsWaitingParties(m, formId, effective.maxSubmissions);
      }
      if (citedBefore.length > 0 || citedAfter.length > 0) {
        await this.formItemImages.claimForSave(m, form.items, formId, userId);
      }
      const stored = await m.save(Form, written as Form);
      if (moves) await this.followFormOpeningMove(m, form);
      if (promotes)
        promoted = await promoteFromWaitlist(
          m,
          formId,
          'form-edit',
          this.logger,
          this.onlineCollects
        );
      return stored;
    });
    await this.tellPromoted(promoted);
    // Replaced or removed: released once no question of any form cites it (a duplicated question
    // still does). After the commit, so the release re-reads the citations this save wrote.
    const dropped = citedBefore.filter((id) => !citedAfter.includes(id));
    if (dropped.length > 0) await this.formItemImages.releaseUncited(dropped, 'question edited');
    return withStatus(saved);
  }

  /**
   * The unpublished revision of a form, for its editor and its preview (owner, 2026-11-08). Gated by
   * `assertFormManager`: a respondent never reads a revision.
   */
  async getDraft(formId: string, userId: string, isGlobalAdmin: boolean): Promise<FormDraftState> {
    const form = await this.assertFormRewriter(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    return readFormDraft(this.formRepo.manager, formId);
  }

  /**
   * Saves what the editor holds as the revision after `baseRevision` (the autosave). The document is
   * stored AS TYPED - a half-built form is what an autosave carries - and judged by the edit's rules
   * only at its publication. A base another save, a publication or a discard moved is refused
   * `409 FORM_DRAFT_CONFLICT`, carrying the current revision: never a silent overwrite.
   */
  async saveDraft(
    formId: string,
    baseRevision: number,
    document: unknown,
    saveId: string | null,
    userId: string,
    isGlobalAdmin: boolean
  ) {
    const form = await this.assertFormRewriter(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!isStorableDraftDocument(document)) {
      this.logger.log(
        `[FORM_DRAFT] ${formId.slice(0, 8)} save refused: not one JSON object within the size bound`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_DRAFT_MALFORMED,
        message: 'A form revision is the editor payload, as one JSON object.',
      });
    }
    // A revision is the editor payload, stored as is in `form_drafts`, never in `forms.items`: it
    // reaches `items` only through `publishChanges` -> `validatedRevision` -> `update`, which runs
    // `normaliseFormBlocks`, so a block is judged exactly once, where it becomes a form's own.
    // A question image the revision cites is bound to this form NOW, under the saver's id: an image
    // uploaded before the form existed (the create page) is then this form's, and a co-manager
    // publishing the revision later is not refused it as somebody else's upload.
    const saved = await this.formRepo.manager.transaction(async (m) => {
      await this.formItemImages.claimForSave(m, document.items, formId, userId);
      return writeFormDraft(m, formId, baseRevision, document, saveId);
    });
    if (!saved) return this.throwDraftConflict(formId, baseRevision, 'save');
    this.logger.debug(
      `[FORM_DRAFT] ${formId.slice(0, 8)} saved revision ${saved.revision} (base ${baseRevision})`
    );
    return saved;
  }

  /**
   * Discards the unpublished revision `revision`: the form stays as published. A revision that moved
   * since the editor read it is refused (another tab's edits are never thrown away unseen). The
   * question images only the discarded document cited are released after the commit.
   */
  async discardDraft(formId: string, revision: number, userId: string, isGlobalAdmin: boolean) {
    const form = await this.assertFormRewriter(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const outcome = await this.formRepo.manager.transaction(async (m) => {
      const current = await readFormDraft(m, formId, true);
      if (current.revision !== revision) return { conflict: true as const };
      if (!current.document) return { conflict: false as const, revision, images: [] as string[] };
      const next = await closeFormDraft(m, formId);
      return {
        conflict: false as const,
        revision: next,
        images: questionImageIds(current.document.items),
      };
    });
    if (outcome.conflict) return this.throwDraftConflict(formId, revision, 'discard');
    this.logger.log(`[FORM_DRAFT] ${formId.slice(0, 8)} revision ${revision} discarded`);
    if (outcome.images.length > 0) {
      await this.formItemImages.releaseUncited(outcome.images, 'form revision discarded');
    }
    return { revision: outcome.revision };
  }

  /**
   * "Publier les modifications" / "Publier" (owner, 2026-11-08): applies the unpublished revision
   * `revision` to the form with EXACTLY the edit's rules (the DTO's validation, then `update`), and
   * empties the revision, in ONE transaction holding the revision's row - so a concurrent autosave
   * waits, then finds its base moved. A DRAFT form is published in that same transaction, after the
   * collection rules a draft's saves skipped (`assertPublishable`); one with no revision is
   * published as it stands. A published form with no revision has nothing to publish (409).
   */
  async publishChanges(
    formId: string,
    revision: number,
    userId: string,
    isGlobalAdmin: boolean,
    overwrite = false,
    confirmedAskers: number | null = null
  ) {
    const form = await this.assertFormRewriter(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const citedBefore = questionImageIds(form.items);
    const outcome = await this.formRepo.manager.transaction(async (m) => {
      // LOCK ORDER, ONE FOR EVERY PATH HOLDING BOTH: the `forms` row FIRST, then its `form_drafts`
      // row. This publication takes them so; the tier retag (`ProductsService`) updates `forms`,
      // then `followRetagInRevisions` updates `form_drafts`; a save (`writeFormDraft`) and a
      // discard lock `form_drafts` alone (the save's fingerprint subquery reads `forms` without a
      // lock). Opposite orders deadlock (40P01) - a 500 for whichever loses.
      //
      // The form is judged as it stands INSIDE this transaction, its row held: a write landing
      // between the manager check above and here (an older build's edit, another publication) is
      // either before this read or waits for the commit. A draft with no revision is published as
      // this locked row is.
      const locked = await m.findOne(Form, {
        where: { id: formId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked || locked.deletedAt) return { refused: 'gone' as const };
      const current = await readFormDraft(m, formId, true);
      if (current.revision !== revision) return { refused: 'conflict' as const };
      const wasDraft = locked.status === FORM_DRAFT;
      if (!current.document && !wasDraft) return { refused: 'empty' as const };
      // Written since the revision started (an older build editing the form directly): publishing
      // would undo that write unseen, so it is refused unless the manager confirmed the overwrite.
      // The form's row is taken here whatever the answer is used for: an overwrite publishes over
      // the form as it stands NOW, not as a write landing between this read and the update.
      const changed = current.document ? await formChangedSinceRevision(m, formId) : false;
      if (changed && !overwrite) return { refused: 'changed' as const };
      let saved: Form = locked;
      if (current.document) {
        const dto = await this.validatedRevision(current.document);
        saved = (await this.update(formId, dto, userId, isGlobalAdmin, m, confirmedAskers)) as Form;
      }
      if (wasDraft) {
        await this.assertPublishable(saved);
        await m
          .createQueryBuilder()
          .update(Form)
          .set({ status: FORM_PUBLISHED })
          .where('id = :id AND status = :draft', { id: formId, draft: FORM_DRAFT })
          .execute();
      }
      const next = current.document ? await closeFormDraft(m, formId) : current.revision;
      // EVERY PUBLISHED REVISION PROMOTES, as every save of a published form does (`update`): a
      // capacity raised or cleared frees places, and a payment mode turned back on lifts a frozen
      // list. In this transaction, the form's row already held (`waitlist.ts`), told after the
      // commit; nobody waiting or no place free promotes nobody. A draft holds no answer to promote.
      const promoted = !wasDraft
        ? await promoteFromWaitlist(m, formId, 'form-edit', this.logger, this.onlineCollects)
        : [];
      return { refused: null, revision: next, items: saved.items as unknown, wasDraft, promoted };
    });
    if (outcome.refused === 'gone') throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (outcome.refused === 'conflict') return this.throwDraftConflict(formId, revision, 'publish');
    if (outcome.refused === 'changed') {
      this.logger.log(
        `[FORM_DRAFT] ${formId.slice(0, 8)} revision ${revision} not published: the form was written since it started`
      );
      throw new ConflictException({
        statusCode: 409,
        code: FORM_CHANGED_SINCE_REVISION,
        message:
          'This form was changed outside its unpublished revision since the revision started.',
      });
    }
    if (outcome.refused === 'empty') {
      this.logger.log(
        `[FORM_DRAFT] ${formId.slice(0, 8)} publish of revision ${revision} refused: no unpublished change`
      );
      throw new ConflictException({
        statusCode: 409,
        code: FORM_DRAFT_EMPTY,
        message: 'This form holds no unpublished changes.',
      });
    }
    this.logger.log(
      `[FORM_DRAFT] ${formId.slice(0, 8)} revision ${revision} published${outcome.wasDraft ? ', and the form with it' : ''}${overwrite ? ' (overwrite confirmed)' : ''}`
    );
    await this.tellPromoted(outcome.promoted);
    // Replaced or removed by the published revision: released once nothing cites it, after the commit.
    const citedAfter = questionImageIds(outcome.items);
    const dropped = citedBefore.filter((id) => !citedAfter.includes(id));
    if (dropped.length > 0) await this.formItemImages.releaseUncited(dropped, 'revision published');
    return { id: formId, status: FORM_PUBLISHED, revision: outcome.revision };
  }

  /**
   * A stored revision read as the edit route reads its body: the global pipe's validation
   * (`whitelist`, `transform`), the `draft` flag dropped (publishing is this route's own job).
   */
  private async validatedRevision(document: Record<string, unknown>): Promise<CreateFormDto> {
    const { draft: _draft, clientCreateId: _key, ...body } = document;
    const dto = plainToInstance(CreateFormDto, body);
    const errors = await validate(dto, { whitelist: true });
    if (errors.length > 0) {
      const messages = validationMessages(errors);
      this.logger.log(`[FORM_DRAFT] revision refused by validation: ${messages.join('; ')}`);
      throw new BadRequestException({
        statusCode: 400,
        code: FORM_DRAFT_INVALID,
        message: messages,
      });
    }
    return dto;
  }

  /** The typed 409 of a revision moved under its writer, carrying the revision it moved to. */
  private async throwDraftConflict(formId: string, base: number, what: string): Promise<never> {
    const current = await readFormDraft(this.formRepo.manager, formId);
    this.logger.log(
      `[FORM_DRAFT] ${formId.slice(0, 8)} ${what} on revision ${base} refused: it is at ${current.revision}`
    );
    throw new ConflictException({
      statusCode: 409,
      code: FORM_DRAFT_CONFLICT,
      message: 'This form was changed elsewhere since it was opened.',
      revision: current.revision,
      // The save that wrote it: a client whose answer was lost recognises its own and adopts it.
      saveId: current.saveId,
      // And the saves before it: a device copy whose own save is here landed, and nothing of it is lost.
      recentSaveIds: current.recentSaveIds,
    });
  }

  /** What a draft owes before it is answerable: the collection rules its saves skipped. */
  private async assertPublishable(form: Form): Promise<void> {
    await this.assertMayCollectNow(form as unknown as CreateFormDto, form.associationId, 'publish');
  }

  /**
   * Deletes a form: ARCHIVED when it holds submissions (they are the payers' records and
   * `submissions_form_fk` forbids orphaning them), removed outright when it holds none - see
   * `retireForms`. Requires owner, co-owner, global admin, or MANAGE_FORMS flag. Deleting an
   * already archived form is a no-op that still answers ok.
   */
  async delete(formId: string, userId: string, isGlobalAdmin: boolean) {
    const form = await this.assertFormRegulator(formId, userId, isGlobalAdmin);
    // ONE transaction: an anonymous form's waiting answers are released under its lock, which a plain
    // manager would drop at once (`releaseHeldAnswersUnderLock` refuses to run without one).
    await this.formRepo.manager.transaction('READ COMMITTED', (m) =>
      retireForms(m, { formId: form.id })
    );
    // A removed form cites nothing any more; an archived one still does, and keeps its images.
    const images = questionImageIds(form.items);
    if (images.length > 0) await this.formItemImages.releaseUncited(images, 'form deleted');
    return { ok: true };
  }

  /**
   * "Clore le formulaire" and "Rouvrir" (owner, 2026-11-16): sets `closedAt` to now, or clears it,
   * without going through an edit - the end is not part of the unpublished revision (it is excluded
   * from its fingerprint), so closing never shows "Modifications non publiees". Gated by
   * `assertFormManager`. Closing a form already closed keeps its first end date; reopening clears
   * the column whether the end is past or still to come. A payment already issued settles through
   * the submission's own paths, which never read `closedAt` (see forms.md). Closing a form whose
   * opening is still to come is refused (`FORM_CLOSE_NOT_OPEN_YET`).
   */
  async setClosed(formId: string, closed: boolean, userId: string, isGlobalAdmin: boolean) {
    const form = await this.assertFormRegulator(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const now = new Date();
    const alreadyClosed = !!form.closedAt && new Date(form.closedAt) <= now;
    // A form not open yet is not closed: its end would precede its opening (lead, 2026-11-16).
    if (closed && !alreadyClosed) {
      try {
        assertMayCloseAt(form.opensAt, now);
      } catch (e) {
        this.logger.log(
          `[FORMS] close of ${formId.slice(0, 8)} refused: it opens ${new Date(form.opensAt!).toISOString()}`
        );
        throw e;
      }
    }
    const closedAt = closed ? (alreadyClosed ? new Date(form.closedAt!) : now) : null;
    this.logger.log(
      `[FORMS] ${closed ? 'close' : 'reopen'} form=${formId.slice(0, 8)} by=${userId.slice(0, 8)}` +
        ` was=${form.closedAt ? new Date(form.closedAt).toISOString() : 'open'}`
    );
    // A close or a reopening starts the question put to a left-open form over: nothing is asked
    // about the earlier state any more (`stale-open-forms.ts`).
    await this.formRepo.update({ id: formId }, { closedAt, staleAskedAt: null, staleKeptAt: null });
    // A closed anonymous form delivers its waiting answers now, as its state allows. The close is
    // done whatever happens here: a failed release stays held and the hourly sweep takes it.
    if (closed && form.anonymous) await this.releaseOrAccuse(formId, 'close', now);
    // The state is judged HERE, on the server's clock: the row of a phone behind it follows this.
    return {
      id: formId,
      closedAt,
      windowState: formWindowState({ opensAt: form.opensAt, closedAt }, now),
    };
  }

  /**
   * "Fixer une date" (the question put to a form left open, `stale-open-forms.ts`): writes a closing
   * date IN THE FUTURE on an open form, apart from the revision like "Clore" (the end is not part of
   * it). A past or present instant is a close and is refused (400 `FORM_CLOSING_DATE_PAST`: the
   * button "Fermer" is for that); an end that does not fall after the opening is refused by
   * `assertWindowOrdered`. The same rights as an edit (`assertFormRewriter`: a closing date is the form window, decision 8).
   */
  async setClosingDate(formId: string, closedAt: Date, userId: string, isGlobalAdmin: boolean) {
    const form = await this.assertFormRewriter(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const now = new Date();
    if (Number.isNaN(closedAt.getTime())) {
      throw new BadRequestException(formAreaRefusal('FORM_CLOSED_AT_INVALID'));
    }
    if (closedAt.getTime() <= now.getTime()) {
      throw formRefusal(
        FORM_CLOSING_DATE_PAST,
        'The closing date must be in the future: use "Clore le formulaire" to close it now.'
      );
    }
    assertWindowOrdered(form.opensAt, closedAt);
    this.logger.log(
      `[FORMS] closing date form=${formId.slice(0, 8)} by=${userId.slice(0, 8)} at=${closedAt.toISOString()}`
    );
    // CONDITIONAL on the form still being open and published: a close committing since the read
    // above (the manager's own, or another's) is never overwritten by a date.
    const written = await this.formRepo.update(
      { id: formId, closedAt: IsNull(), status: 'published', deletedAt: IsNull() },
      { closedAt, staleAskedAt: null, staleKeptAt: null }
    );
    if (!written.affected) {
      this.logger.log(`[FORMS] closing date form=${formId.slice(0, 8)} refused: not open any more`);
      throw new ConflictException({
        statusCode: 409,
        code: FORM_CLOSING_DATE_NOT_OPEN,
        message: 'This form is closed, not published or already has an end: a date cannot be set.',
      });
    }
    return {
      id: formId,
      closedAt,
      windowState: formWindowState({ opensAt: form.opensAt, closedAt }, now),
    };
  }

  /**
   * "Garder ouvert": answers the question put to a form left open without changing the form. It hides
   * the question and clears its bell rows; the form is asked about again only after a new answer
   * arrives and the silence has lasted the whole window again (`stale-open-forms.ts`). Gated by
   * `assertFormManager`; a form nobody asked about is left as it is (`changed: false`).
   */
  async keepOpen(formId: string, userId: string, isGlobalAdmin: boolean) {
    const form = await this.assertFormRegulator(formId, userId, isGlobalAdmin);
    if (form.deletedAt) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const changed = await keepFormOpen(this.formRepo.manager, formId, new Date());
    this.logger.log(`[FORMS] keep open form=${formId.slice(0, 8)} by=${userId.slice(0, 8)}`);
    return { id: formId, changed };
  }

  /**
   * Throws ForbiddenException unless the caller is the submitter
   * or passes assertFormManager checks on the parent form.
   */
  async assertSubmissionAccess(
    submissionId: string,
    callerId: string,
    isGlobalAdmin: boolean
  ): Promise<void> {
    const sub = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!sub) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    if (sub.userId === callerId) return;
    await this.assertFormAnswersReader(sub.formId, callerId, isGlobalAdmin);
  }

  /**
   * Refuses, BEFORE any payment request is opened, a paid answer to a form that grants a cotisation
   * tier the submitter could not be granted - the boutique checkout's rule, with a form's own
   * wording (`formTierRefusal`): a tier that no longer exists - deleted - (`FORM_TIER_NOT_SOLD`, for
   * everybody: the grant would throw on it), the tier already held (`FORM_TIER_ALREADY_HELD`), or
   * one that is not a rise over the tier held (`TIER_NOT_A_RISE`, `TIER_NOT_RANKABLE`). Without it
   * the money was taken and the grant refused afterwards, leaving a refund owed
   * (`paid_not_granted`). A pre-check: the grant re-ranks under the buyer's tier lock when the
   * payment lands (`grantCotisantIfARise`).
   */
  private async assertGrantedTierIsARise(
    form: Pick<Form, 'id' | 'grantsCotisation' | 'cotisationVariantKey' | 'associationId'>,
    userId: string | undefined
  ): Promise<void> {
    if (!form.grantsCotisation || !form.associationId || !userId) return;
    // The boutique's rule (`cotisationGrantRefusal`): with no cotisation mode the grant would refuse
    // ("not enabled") after the money was taken, whoever the submitter is.
    const disabled = cotisationGrantRefusal({
      cotisationMode: await this.userTagService.cotisationModeOf(form.associationId),
    });
    if (disabled) {
      this.logger.warn(
        `[Forms] submit refused (${disabled.code}): form=${form.id.slice(0, 8)} grants a cotisation ` +
          `of assoc=${form.associationId.slice(0, 8)}, whose cotisations are disabled`
      );
      throw new ConflictException(refusalBody(409, disabled.code, disabled.message));
    }
    const rank = await this.formTierRank(form.associationId, userId, form.cotisationVariantKey);
    const refusal = formTierRefusal(rank);
    this.logger.debug(
      `[Forms] granted tier rank: form=${form.id.slice(0, 8)} user=${userId.slice(0, 8)} ` +
        `tier=${form.cotisationVariantKey ?? 'base'} rank=${rank}`
    );
    if (!refusal) return;
    this.logger.log(
      `[Forms] submit refused (${refusal.code}): form=${form.id.slice(0, 8)} user=${userId.slice(0, 8)} ` +
        `tier=${form.cotisationVariantKey ?? 'base'} cannot be granted (rank=${rank})`
    );
    throw new ConflictException(refusalBody(409, refusal.code, refusal.message));
  }

  /**
   * Where the tier a paid form grants stands for `userId`: `not-sold` when the association has
   * cotisation tiers and none carries `variantKey` - its product was deleted, since the catalogue
   * keeps tiers taken off sale (the grant validates against that same catalogue and would refuse
   * it) - else the ranked grant's own decision (`rankCotisationTier`), handed the catalogue already
   * read so it is read once. An association with no cotisation at all answers `none`, as before.
   */
  private async formTierRank(
    associationId: string,
    userId: string,
    variantKey: string | null
  ): Promise<FormTierRank> {
    const tiers = await this.userTagService.listCotisationTiers(associationId);
    if (tiers.length > 0 && !tiers.some((t) => t.variantKey === variantKey)) {
      this.logger.warn(
        `[Forms] the form's tier ${variantKey ?? 'base'} no longer exists among the ${tiers.length} ` +
          `tier(s) of assoc=${associationId.slice(0, 8)} - no paid answer is taken until the form is fixed`
      );
      return 'not-sold';
    }
    return this.userTagService.rankCotisationTier(associationId, userId, variantKey, tiers);
  }

  /**
   * Grants the form's configured cotisation tier to a submitter whose payment just landed.
   * Shared by the online-payment confirmation path (`markPaid`) and the cash validation path, which had a copy
   * each.
   *
   * Best-effort by design: the payment is a fact by the time this runs, so a failure here must not
   * unwind it - but it is logged as an error, because a paid cotisation that granted nothing is a
   * user who will be told they are not a member. Answers `failed` ONLY when a retry could succeed
   * (the grant threw - the tier lock or a read included), which is what `fulfilPayment` releases its
   * claim on; `not-granted` when the locked grant refused it (`grantCotisantIfARise`: the tier held
   * already, not a rise, or a tier the form's `notCotisation` excludes held) - final, not retried.
   */
  private async grantCotisationIfConfigured(
    form: Pick<
      Form,
      'grantsCotisation' | 'cotisationVariantKey' | 'associationId' | 'submitCondition'
    >,
    userId: string,
    grantedBy: string,
    metadata: Record<string, unknown>
  ): Promise<'granted' | 'not-granted' | 'failed'> {
    if (!form.grantsCotisation) return 'granted';
    if (!form.associationId) {
      this.logger.error(
        '[UserTag] Form grants a cotisation but names no beneficiary association - nothing to be ' +
          'a member of. The create/update DTO must reject this pairing.'
      );
      return 'granted';
    }
    try {
      // Decided under the buyer's tier lock, so a shop settlement committed while the payment was
      // in flight is seen: never a renewal of the tier held (its price taken twice), never a held
      // tier the form is for people WITHOUT (`notCotisation`), never a move down by the XOR.
      const outcome = await this.userTagService.grantCotisantIfARise(
        form.associationId,
        userId,
        grantedBy,
        form.cotisationVariantKey,
        metadata,
        form.submitCondition?.notCotisation ?? null
      );
      return 'granted' in outcome ? 'granted' : 'not-granted';
    } catch (e) {
      this.logger.error(
        `[UserTag] Failed to grant cotisation tier "${form.cotisationVariantKey ?? 'base'}" of ` +
          `assoc=${form.associationId.slice(0, 8)} to user=${userId.slice(0, 8)}`,
        e
      );
      return 'failed';
    }
  }

  /**
   * Runs what a landed payment buys - the cotisation (only when a seat was given) and the purchase
   * record - each AT MOST ONCE, decided by a durable flag on the row (migration 084). A payment that
   * landed `paid_over_capacity` also tells the form's managers, once, on the same rule (migration
   * 102, `FormOrganiserAlertService`), while that alert is switched on.
   *
   * Both effects run after the payment's own transaction committed, so a crash between the two, or
   * a failed grant, used to be lost for good, and a replay used to run both again. Now each effect
   * is CLAIMED first (`claimFulfilment`, a conditional UPDATE only one caller can win) and released
   * if it failed, so the next replay of the same payment retries exactly what is missing. No clock.
   */
  private async fulfilPayment(
    submission: Pick<Submission, 'id' | 'formId' | 'userId' | 'totalPaid' | 'paymentStatus'> &
      Partial<Pick<Submission, 'depositCents' | 'depositPaidAt' | 'balancePaidAt'>>,
    seatGiven: boolean,
    how: {
      grantedBy: string;
      paymentMethod: 'online' | 'cash';
      metadata: Record<string, unknown>;
    }
  ): Promise<void> {
    const form = await this.formRepo.findOne({
      where: { id: submission.formId },
      select: {
        id: true,
        title: true,
        ownerId: true,
        grantsCotisation: true,
        cotisationVariantKey: true,
        associationId: true,
        submitCondition: true,
      },
    });
    if (!form) {
      this.logger.error(
        `[Forms] fulfilment of submission ${submission.id}: form ${submission.formId} not found - ` +
          'nothing granted, nothing recorded'
      );
      return;
    }
    // A guest's payment (a public form, `userId` null) has nobody to grant a cotisation to. A public
    // form cannot be saved with a grant (`assertPublicConfigValid`), so a granting form holding a
    // guest row was made private after the guest answered: the money is real, the grant cannot be.
    // ERROR, once: the flag is claimed and kept, so a replay of the payment does not say it again.
    // A tier refused as not a rise is a payment taken for nothing granted: its purchase record says
    // so (`paid_not_granted`), the durable marker the association's purchases and the hourly report
    // read. `grant` is what THIS call decided; null when it ran no grant (`formTierDelivered`).
    let grant: 'granted' | 'not-granted' | 'failed' | null = null;
    if (seatGiven && (await this.claimFulfilment(submission.id, 'cotisationGrantedAt'))) {
      if (!submission.userId) {
        if (form.grantsCotisation) {
          this.logger.error(
            `[Forms] submission ${submission.id} was paid by a guest on form ${form.id}, which ` +
              'grants a cotisation: there is no account to grant it to - nothing granted'
          );
        }
      } else {
        const granted = await this.grantCotisationIfConfigured(
          form,
          submission.userId,
          how.grantedBy,
          how.metadata
        );
        if (granted === 'failed')
          await this.releaseFulfilment(submission.id, 'cotisationGrantedAt');
        grant = granted;
      }
    }
    // The money that landed, part by part (`form-instalments.ts`): an answer paid in one time has ONE
    // part, its whole total; one paid in two times has the deposit once it landed and the balance once
    // it landed, each recorded ONCE under its own claim and its own order_ref, so each is refunded
    // through its own request.
    if (form.associationId && submission.totalPaid > 0) {
      for (const part of this.landedParts(submission)) {
        if (!(await this.claimFulfilment(submission.id, part.flag))) continue;
        try {
          const delivered = await this.formTierDelivered(form, submission, seatGiven, grant);
          // The Business the part's request was issued to (migration 169): kept on the record, so
          // the payment keeps it if the answer is ever deleted. `select: false` on the answer.
          const refs =
            how.paymentMethod === 'online'
              ? ((await this.submissionRepo.findOne({
                  where: { id: submission.id },
                  select: {
                    id: true,
                    lydiaVendorToken: true,
                    lydiaOrderRef: true,
                    depositVendorToken: true,
                    depositOrderRef: true,
                  },
                })) ?? null)
              : null;
          const lydiaVendorToken =
            (part.deposit ? refs?.depositVendorToken : refs?.lydiaVendorToken) ?? null;
          if (how.paymentMethod === 'online' && !lydiaVendorToken) {
            // Since migration 120 every issued request writes it: an online payment without one is
            // a writer that skipped it, and the platform's flux will count this payment nowhere.
            this.logger.error(
              `[PurchaseRecord] submission ${submission.id}: online payment recorded with NO Business ` +
                '(lydiaVendorToken) - counted nowhere by the Lydia flux'
            );
          }
          await this.purchaseRecordService.create({
            userId: submission.userId,
            source: 'form',
            formId: submission.formId,
            submissionId: submission.id,
            amountCents: part.amountCents,
            paymentMethod: how.paymentMethod,
            status: receivedStatus(delivered),
            associationId: form.associationId,
            productName: form.title ?? 'Formulaire',
            lydiaVendorToken,
            // Only a part of a plan names its own order_ref: a whole payment is the answer's own.
            lydiaOrderRef: part.planned
              ? ((part.deposit ? refs?.depositOrderRef : refs?.lydiaOrderRef) ?? null)
              : null,
          });
          this.logger.log(
            `[PurchaseRecord] submission ${submission.id}: ${part.label} ${part.amountCents} cents recorded`
          );
        } catch (e) {
          this.logger.error(
            `[PurchaseRecord] Failed to record ${how.paymentMethod} purchase (${part.label}) for submission ` +
              `${submission.id} - released for the next replay`,
            e
          );
          await this.releaseFulfilment(submission.id, part.flag);
        }
      }
    }
    if (submission.paymentStatus === 'paid_over_capacity') {
      await this.alertOrganisersOnce(submission, form);
    }
  }

  /**
   * The payments of an answer that LANDED, each as one purchase record to write (`landedParts`):
   * the whole total of an answer paid in one time, or the deposit and/or the balance of one paid in
   * two times, with the claim flag that makes each recorded exactly once.
   */
  private landedParts(
    row: Pick<Submission, 'totalPaid'> &
      Partial<Pick<Submission, 'depositCents' | 'depositPaidAt' | 'balancePaidAt'>>
  ): Array<{
    flag: FulfilmentFlag;
    amountCents: number;
    deposit: boolean;
    planned: boolean;
    label: string;
  }> {
    if (row.depositCents == null) {
      return [
        {
          flag: 'purchaseRecordedAt',
          amountCents: row.totalPaid,
          deposit: false,
          planned: false,
          label: 'payment',
        },
      ];
    }
    const parts: ReturnType<FormsService['landedParts']> = [];
    if (row.depositPaidAt) {
      parts.push({
        flag: 'purchaseRecordedAt',
        amountCents: row.depositCents,
        deposit: true,
        planned: true,
        label: 'deposit',
      });
    }
    if (row.balancePaidAt) {
      parts.push({
        flag: 'balanceRecordedAt',
        amountCents: row.totalPaid - row.depositCents,
        deposit: false,
        planned: true,
        label: 'balance',
      });
    }
    return parts;
  }

  /**
   * Whether the tier a paid form grants was delivered, as its purchase record must say
   * (`receivedStatus`). `grant` is the decision THIS call took, when it took one. When it took none -
   * a replay whose grant was claimed by an earlier run, or a late payment that landed with no seat
   * and so ran no grant - the answer is read from DURABLE state: without a seat nothing was granted,
   * otherwise the form's tier is delivered only when its held tag names THIS answer
   * (`metadata.submissionId`, written by the grant). A tier merely held - bought in the shop, so
   * the locked grant refused to renew it - is not this payment's delivery, and the refund it is owed
   * survives a record write that failed and was replayed. A form that grants no tier,
   * or a guest's payment (nobody to grant to, logged where it is claimed), is delivered as paid.
   * Every "not delivered" is logged at ERROR. The read can OVER-mark - a replay racing the run that
   * is still granting, a failed grant a later replay retries, a tier risen from since - and nothing
   * clears a mark, so the mark says "check before refunding", never "refund".
   */
  private async formTierDelivered(
    form: Pick<Form, 'id' | 'grantsCotisation' | 'cotisationVariantKey' | 'associationId'>,
    submission: Pick<Submission, 'id' | 'userId'>,
    seatGiven: boolean,
    grant: 'granted' | 'not-granted' | 'failed' | null
  ): Promise<boolean> {
    if (!form.grantsCotisation || !form.associationId || !submission.userId) return true;
    if (grant === 'granted') return true;
    // Refused under the tier lock (`grantCotisantIfARise`): logged at ERROR there already.
    if (grant === 'not-granted') return false;
    const tier = form.cotisationVariantKey ?? 'base';
    if (!seatGiven) {
      this.logger.error(
        `[Forms] submission ${submission.id} on form ${form.id} paid with no seat given: tier ` +
          `${tier} NOT granted - recorded paid_not_granted, a refund is owed unless it is granted by hand`
      );
      return false;
    }
    const delivered = await this.userTagService.holdsTierDeliveredBy(
      submission.userId,
      form.associationId,
      form.cotisationVariantKey,
      submission.id
    );
    if (delivered) {
      this.logger.debug(
        `[Forms] submission ${submission.id}: tier ${tier} held as this answer's delivery - recorded paid`
      );
      return true;
    }
    this.logger.error(
      `[Forms] submission ${submission.id} on form ${form.id}: tier ${tier} is not held as this ` +
        `answer's delivery at record time (grant ${grant ?? 'decided by another run'}) - recorded ` +
        'paid_not_granted; if it is held, it was held already when the payment landed: refund, do ' +
        'not grant by hand'
    );
    return false;
  }

  /**
   * Tells the form's managers, AT MOST ONCE, that this payment landed on a full form: the flag is
   * claimed before the notice is written and released if writing it failed, so the next replay of
   * the same payment retries it. Nothing is claimed while the alert is switched off
   * (`FORM_ORGANISER_ALERT_ENABLED`), so a row settled then is not marked as told.
   */
  private async alertOrganisersOnce(
    submission: Pick<Submission, 'id' | 'formId' | 'userId'>,
    form: Pick<Form, 'id' | 'title' | 'ownerId' | 'associationId'>
  ): Promise<void> {
    const submissionId = submission.id;
    if (!this.organiserAlert.enabled()) {
      this.logger.debug(
        `[Forms] submission ${submissionId} over capacity: organiser alert switched off - not told`
      );
      return;
    }
    if (!(await this.claimFulfilment(submissionId, 'organiserNotifiedAt'))) return;
    try {
      // A payer in line keeps their place, so the managers are told a refund is owed only if they
      // are never promoted - not that one is owed now. Who can refund is read from the Business the
      // answer's request was issued to (`select: false` on the answer).
      const issued = await this.submissionRepo.findOne({
        where: { id: submissionId },
        select: { id: true, lydiaVendorToken: true },
      });
      await this.organiserAlert.tell(form, {
        payerInLine: await this.payerWaitsInLine(submission),
        submissionId,
        vendorToken: issued?.lydiaVendorToken ?? null,
      });
    } catch (e) {
      this.logger.error(
        `[Forms] organiser alert for submission ${submissionId} (form ${form.id}) not written - ` +
          'released for the next replay',
        e
      );
      await this.releaseFulfilment(submissionId, 'organiserNotifiedAt');
    }
  }

  /**
   * Whether the person who paid this answer is on its form's waiting list: a late payment landed
   * `paid_over_capacity` keeps their place, and their turn converts this answer to `paid`
   * (`planPromotion`, `waitlist.ts`) - so the refund is owed only if they are never promoted.
   */
  private async payerWaitsInLine(
    submission: Pick<Submission, 'formId' | 'userId'>
  ): Promise<boolean> {
    if (!submission.userId) return false;
    return (
      (await this.submissionRepo.count({
        where: { formId: submission.formId, userId: submission.userId, paymentStatus: WAITING },
      })) > 0
    );
  }

  /** Takes a fulfilment flag if nobody has: true for exactly one caller, ever (until released). */
  private async claimFulfilment(submissionId: string, flag: FulfilmentFlag): Promise<boolean> {
    const result = await this.submissionRepo
      .createQueryBuilder()
      .update()
      .set({ [flag]: () => 'now()' })
      .where('id = :id', { id: submissionId })
      .andWhere(`"${flag}" IS NULL`)
      .execute();
    const won = (result.affected ?? 0) === 1;
    if (!won) this.logger.debug(`[Forms] ${flag} already set on submission ${submissionId}`);
    return won;
  }

  /** Gives a claimed flag back after its effect failed, so a replay retries it. */
  private async releaseFulfilment(submissionId: string, flag: FulfilmentFlag): Promise<void> {
    await this.submissionRepo.update(submissionId, { [flag]: null });
  }

  /**
   * Per-user submission state, capacity, and everything the fill page needs to show a price.
   *
   * The pricing half used to be one boolean, `memberPricing`. It is now the submitter's own SLICE of
   * the grid: the profile criteria resolved here, the answer criteria and their prices handed over
   * so the page can total live. The page still derives no rule of its own - it renders what this
   * says, which is why swapping the rule underneath it has twice needed no client change.
   */
  async hasSubmission(
    formId: string,
    userId: string,
    withAnswers = false
  ): Promise<{
    hasSubmitted: boolean;
    paymentStatus?: string;
    /** The id of the caller's own seat-holding row, when there is one. */
    submissionId?: string;
    formFull: boolean;
    /** The limited options with no place left, to grey on the page (`option-quota.ts`). */
    fullOptions?: { itemId: string; optionId: string }[];
    pricing: PricingView | null;
    /** Questions this submitter cannot see because of a PROFILE criterion, answers aside. */
    hiddenItemIds: string[];
    maySubmit: boolean;
    /**
     * Why `submitCondition` excludes this person, typed - the code `submit` would refuse them with -
     * or null. `maySubmit` stays the answer an older client reads; this only lets a newer one say
     * WHY (`FORM_COTISATION_HELD`: they already hold the cotisation the form is for people without).
     */
    refusalCode: SubmitRefusalCode | null;
    /**
     * Each priced grid's prices for THIS person (their category resolved here, from their profile):
     * the page shows and totals them, `submit` recomputes what is charged. Never another category's.
     */
    productGridPrices: ProductGridPrices;
    /**
     * EVERY distinct slice the person's cursus give (D32, `displaySlices`): the page totals each for
     * the answers given and shows the cheapest, with `submit`'s own rule. `pricing` and
     * `productGridPrices` above are [LEGACY] - the FIRST slice, for a page older than D32.
     */
    cursusSlices: CursusSlice[];
    /**
     * The caller's answer whose online payment ended without money and may be paid again
     * ("Reprendre le paiement", `payment-resume.ts`), or null. Offered only when nothing else answers
     * for them, the form is open, takes online payment and has a seat: the route re-checks each.
     */
    resumable: ResumableAnswer | null;
    /**
     * THE WAITING LIST (`waitlist.ts`), absent from a server older than it: `open` when an answer
     * given now while the form is full would wait in line (the page then offers to join it), and the
     * caller's own `rank` - 1 for the first - while their answer waits, else null.
     */
    waitlist?: { open: boolean; rank: number | null };
    /**
     * The caller's answer whose online payment ended without money and may be settled IN PERSON
     * instead ("Payer en direct", `payment-cash-switch.ts`), or null. The same answer `resumable`
     * names when both are offered; offered only when the form takes cash, whatever online's state
     * (a form whose online payments are paused still takes cash). The route re-checks each.
     */
    cashSwitchable: ResumableAnswer | null;
    /**
     * The caller's OWN answers, read-only (owner, 2026-11-21: "je voudrais pouvoir voir ma reponse,
     * meme si l'editeur m'interdit de la modifier"), present only when asked (`withAnswers`, the fill
     * page; the feed's cards do not ask). Every row `answerHoldingWhere` counts as an answer of THIS
     * account, newest first, each with the questions that fixed its price (`lockedItemIds`). ALWAYS
     * EMPTY on an anonymous form: its rows name nobody, so there is no "yours" to give back
     * (principle 1); the fill page shows the device's own copy there instead. Absent from a server
     * older than it, which the page reads as "not served" and draws what it drew before.
     */
    myAnswers?: OwnAnswerView[];
    /**
     * The caller's live seat hold on this capped form ("Reserver ma place", migration 186): the
     * seconds it has left, read from the database clock, or null when they hold none. Absent from a
     * server older than it, which the page reads as "no hold offered".
     */
    seatHold?: { secondsLeft: number } | null;
    /**
     * The caller's answer is `pending` on a request it NAMES that a retry can settle ("Payer à
     * nouveau", `resumePayment`): carried to the page so it never offers what the route would refuse
     * (a request being issued, one with no Business to settle it with). Absent from an older server.
     */
    openRetryable?: boolean;
  }> {
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form)
      return {
        hasSubmitted: false,
        formFull: false,
        pricing: null,
        hiddenItemIds: [],
        maySubmit: false,
        refusalCode: null,
        productGridPrices: {},
        cursusSlices: [],
        resumable: null,
        cashSwitchable: null,
        ...(withAnswers ? { myAnswers: [] } : {}),
      };

    // Check global capacity independently of per-user state (but for the caller's own hold)
    const formFull = await this.isFormFull(form, userId);
    const fullOptions = await fullOptionsOf(this.submissionRepo.manager, formId, form.items ?? []);

    const facts = await this.factsFor(form, userId);
    // Every distinct cursus slice goes to the page, which totals each live (D32, `form-quote.ts`);
    // the first is also served alone, for a page older than D32.
    const cursusSlices = displaySlices(form, facts);
    const { pricing, productGridPrices } = cursusSlices[0];
    if (cursusSlices.length > 1) {
      this.logger.debug(
        `[FORMS] check form=${form.id.slice(0, 8)} slices=${cursusSlices.length} (one per distinct cursus)`
      );
    }
    // A profile row where EVERY combination is unavailable - through every cursus - is a form this
    // person cannot answer whatever they click, which is the same outcome as an audience condition
    // refusing them - so it is reported the same way rather than shown as a form with no price.
    const noCombinationAvailable = cursusSlices.every(sliceOffersNothing);
    // The same classification `submit` refuses with, so the page and the 403 are one fact.
    const refusalCode = submitRefusalCode(form.submitCondition, facts);
    const maySubmit = refusalCode === null && !noCombinationAvailable;
    // Only the PROFILE half is resolved here. An answer condition stays for the page to evaluate as
    // the person types, which it already did for `dependsOn` - so no predicate is duplicated there.
    const hiddenItemIds = profileHiddenItemIds((form.items ?? []) as ConditionalItem[], facts);

    if (form.allowMultipleSubmissions)
      return {
        hasSubmitted: false,
        formFull,
        fullOptions,
        pricing,
        hiddenItemIds,
        maySubmit,
        refusalCode,
        productGridPrices,
        cursusSlices,
        resumable: null,
        cashSwitchable: null,
        seatHold: await this.seatHoldOf(form, userId),
        ...(withAnswers
          ? {
              myAnswers: form.anonymous
                ? this.noOwnAnswerOnAnonymous(form)
                : this.ownAnswerViews(
                    form,
                    await this.submissionRepo.find({
                      where: answerHoldingWhere(formId, { userId }),
                      order: { createdAt: 'DESC' },
                    })
                  ),
            }
          : {}),
      };

    // An anonymous form's answers know no author, so "has this account answered" is read from the
    // registry that knows no answer. The status is always `free`: an anonymous form takes no money.
    if (form.anonymous) {
      const answered = await this.respondentRepo.count({ where: { formId, userId } });
      return {
        hasSubmitted: answered > 0,
        paymentStatus: answered > 0 ? 'free' : undefined,
        formFull,
        pricing,
        hiddenItemIds,
        maySubmit,
        refusalCode,
        productGridPrices,
        cursusSlices,
        resumable: null,
        cashSwitchable: null,
        ...(withAnswers ? { myAnswers: this.noOwnAnswerOnAnonymous(form) } : {}),
      };
    }

    // The same predicate as `submit`'s one-answer guard (`answerHoldingWhere`): what the page calls
    // "answered" is exactly what the server refuses a second answer for - `paid_over_capacity`
    // included, which used to show an active pay button the server then answered 409. A checkout
    // abandoned past the hold is no longer an answer, so the person may answer again.
    // EVERY such row is read, as the guard reads them, and the one shown is the most decided
    // (`pickShownAnswer`): a legacy older `paid` behind a newer live `pending` showed "pending",
    // and the page offered a retry the server then refused with ALREADY_ANSWERED.
    const ownRows = await this.submissionRepo.find({
      where: answerHoldingWhere(formId, { userId }),
      order: { createdAt: 'DESC' },
    });
    const submission = pickShownAnswer(ownRows);
    // A released answer is offered back - paid online again, or settled in person - only where a
    // fresh answer could be given: nothing else answers for the person, the form open and not full.
    // A PROMOTED answer owing its payment (`waitlist.ts`) is offered its online payment whatever its
    // window or its fullness (the seat is its own); it is never switched to cash
    // (`cashSwitchRowRefusal` refuses `payment_due`).
    const offers = { resume: acceptsOnline(form), cash: acceptsCash(form) };
    const due = submission?.paymentStatus === PAYMENT_DUE;
    const released =
      (due && offers.resume) ||
      (!submission && maySubmit && !formFull && isFormOpen(form) && (offers.resume || offers.cash))
        ? await this.releasedAnswerOf(form, userId, offers)
        : { resumable: null, cashSwitchable: null };
    const waitlist = {
      open: waitlistApplies(form),
      rank:
        submission?.paymentStatus === WAITING
          ? await waitlistRank(this.submissionRepo.manager, submission)
          : null,
    };
    if (waitlist.rank !== null) {
      this.logger.debug(`[WAITLIST] check ${formTag(form)}: caller waits at rank ${waitlist.rank}`);
    }
    return {
      waitlist,
      hasSubmitted: !!submission,
      fullOptions,
      paymentStatus: submission?.paymentStatus,
      // The caller's OWN row: a `pending` one is what the page asks `confirm-payment` about, so a
      // payment the payer declined on Lydia's page (no callback, no way back) releases it there.
      submissionId: submission?.id,
      formFull,
      pricing,
      hiddenItemIds,
      maySubmit,
      refusalCode,
      productGridPrices,
      cursusSlices,
      resumable: released.resumable,
      cashSwitchable: released.cashSwitchable,
      seatHold: await this.seatHoldOf(form, userId),
      openRetryable:
        submission?.paymentStatus === 'pending' && offers.resume
          ? await this.openRetryableOf(form, submission.id)
          : false,
      ...(withAnswers ? { myAnswers: this.ownAnswerViews(form, ownRows) } : {}),
    };
  }

  /**
   * The caller's newest RELEASED answer (`resumableWhere`: online, charged, its payment ended with
   * no money), as each offer the form makes may take it up - `resumable` ("Reprendre le paiement")
   * when online is accepted, `cashSwitchable` ("Payer en direct") when cash is - or null for each.
   * Only if the routes would take it: the row's own rule (`resumeRowRefusal`,
   * `cashSwitchRowRefusal`, which agree on a released row), the person may still answer the form,
   * and the stored answer still prices at what it was charged (`assertResumeQuote`). A refusal there
   * offers nothing; the page shows the empty form, as it would to anyone answering anew.
   */
  private async releasedAnswerOf(
    form: Form,
    userId: string,
    offers: { resume: boolean; cash: boolean }
  ): Promise<{ resumable: ResumableAnswer | null; cashSwitchable: ResumableAnswer | null }> {
    const none = { resumable: null, cashSwitchable: null };
    const row = await this.submissionRepo.findOne({
      where: resumableWhere(form.id, userId),
      order: { createdAt: 'DESC' },
      select: {
        id: true,
        totalPaid: true,
        paymentStatus: true,
        paymentMethod: true,
        paymentCancelOrigin: true,
        paymentRequestId: true,
        stripeSessionId: true,
        lydiaVendorToken: true,
        lydiaOrderRef: true,
        answers: true,
        lines: true,
        priceLockedItemIds: true,
        seats: true,
        earlyBirdPercent: true,
      },
    });
    if (!row) return none;
    // The row's own rules, as the routes read them: a request it names must be settleable.
    const settleable = oldRequestSettleable(row, !!form.associationId);
    const resume = offers.resume && resumeRowRefusal(row, false, settleable) === null;
    const cash = offers.cash && cashSwitchRowRefusal(row, settleable) === null;
    if (!resume && !cash) {
      this.logger.debug(
        `[Forms] check ${formTag(form)}: answer ${row.id} (${row.paymentStatus}) is offered back neither way`
      );
      return none;
    }
    try {
      await this.assertResumeQuote(form, row, userId, 'check');
    } catch (err: unknown) {
      if (!(err instanceof HttpException) || err.getStatus() >= 500) throw err;
      const code = (err.getResponse() as { code?: string })?.code ?? err.getStatus();
      this.logger.debug(
        `[Forms] check ${formTag(form)}: answer ${row.id} is not offered back (${code})`
      );
      return none;
    }
    this.logger.debug(
      `[Forms] check ${formTag(form)}: answer ${row.id} (${row.paymentStatus}) offered back ` +
        `(resume=${resume}, cash=${cash})`
    );
    const answer = { submissionId: row.id, amountCents: row.totalPaid };
    return { resumable: resume ? answer : null, cashSwitchable: cash ? answer : null };
  }

  /** Whether a `pending` answer's request is open and settleable, so a retry may be offered. */
  private async openRetryableOf(form: Form, submissionId: string): Promise<boolean> {
    const row = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: {
        id: true,
        paymentRequestId: true,
        stripeSessionId: true,
        lydiaVendorToken: true,
        lydiaOrderRef: true,
        paymentCancelOrigin: true,
      },
    });
    const offered = !!row && namesRequest(row) && oldRequestSettleable(row, !!form.associationId);
    this.logger.debug(`[Forms] check ${formTag(form)}: open-request retry offered=${offered}`);
    return offered;
  }

  /**
   * A RESUME SELLS ONLY WHAT A FRESH SUBMIT WOULD: the stored answer is judged again by the submit's
   * own rules, for this person NOW. The audience rule (`assertMaySubmit`: a cotisation taken since,
   * a condition the form gained), then the whole price (`priceAnswer`: a combination closed since is
   * `FORM_COMBINATION_UNAVAILABLE`, a required question added since is `FORM_ANSWER_MISSING`), and a
   * total that differs from what the answer was charged is `PAYMENT_PRICE_CHANGED` (409). Each is a
   * typed refusal the page answers by sending the member to fill the form again.
   */
  private async assertResumeQuote(
    form: Form,
    row: Pick<
      Submission,
      'id' | 'answers' | 'totalPaid' | 'lines' | 'priceLockedItemIds' | 'seats' | 'earlyBirdPercent'
    >,
    /** The member answering, or undefined for a guest (priced as a guest's submit prices it). */
    userId: string | undefined,
    path: Exclude<PricingPath, 'submit'>
  ): Promise<void> {
    const items = form.items ?? [];
    const answers: Record<string, any> = { ...(row.answers ?? {}) };
    const selections = answerSelections(items, answers);
    const facts = await this.factsFor(form, userId, selections);
    this.assertMaySubmit(form, facts);
    const visible = visibleItemIds(items, facts);
    const visibleAnswers: Record<string, string[]> = {};
    for (const [questionId, value] of Object.entries(selections)) {
      if (visible.has(questionId)) visibleAnswers[questionId] = value;
    }
    const { totalCents: quotedCents, lines } = this.priceAnswer(
      form,
      facts,
      visible,
      visibleAnswers,
      answers,
      { ...answers },
      path
    );
    // The seats and the early-bird percent are the ROW's, frozen when it was sent: a resume never
    // re-judges the instant, so a payment after the early-bird ended keeps its reduced price.
    const totalCents = applyAnswerFactors(quotedCents, {
      seats: Number(row.seats ?? 1),
      earlyBirdPercent: row.earlyBirdPercent ?? null,
    });
    // The WHOLE quote, not only its sum: a price moved from one line to another, or a question that
    // fixes the price now and did not then, is another sale at the same total. A row with no stored
    // snapshot (before migration 166) cannot be compared, and is refused rather than guessed.
    const sameTotal = totalCents === row.totalPaid;
    const sameLines = canonicalJson(lines ?? null) === canonicalJson(row.lines ?? null);
    const sameLocks =
      row.priceLockedItemIds !== null &&
      row.priceLockedItemIds !== undefined &&
      canonicalJson([...row.priceLockedItemIds].sort()) === canonicalJson(priceSnapshot(form));
    if (!sameTotal || !sameLines || !sameLocks) {
      this.logger.log(
        `[Forms] resume of ${row.id} refused: the answer prices at ${totalCents} cents now, ` +
          `${row.totalPaid} when it was given (lines ${sameLines ? 'same' : 'differ'}, price ` +
          `questions ${sameLocks ? 'same' : 'differ'}) ${formTag(form)}`
      );
      throw new ConflictException({
        statusCode: 409,
        code: PAYMENT_PRICE_CHANGED,
        message: 'The price of this answer has changed: fill in the form again.',
      });
    }
  }

  /**
   * The caller's own rows as they may read them back (`toSubmitterView`, the allowlist), each with
   * the questions that fixed its price (`rowLockedItemIds`, the edit's own rule): the page draws
   * those with the lock line even where nothing may be changed. The rows were read with the
   * caller's `userId`, so another account's row is never among them - it answers what an absent one
   * does.
   */
  private ownAnswerViews(form: Form, rows: Submission[]): OwnAnswerView[] {
    this.logger.debug(`[FORMS] own answers form=${form.id.slice(0, 8)} rows=${rows.length}`);
    return rows.map((row) => ({
      ...toSubmitterView(row),
      lockedItemIds: [...rowLockedItemIds(form, row)],
    }));
  }

  /** An anonymous form's rows name nobody: the server has no answer of the caller to give back. */
  private noOwnAnswerOnAnonymous(form: Form): OwnAnswerView[] {
    this.logger.debug(
      `[FORMS] own answers form=${form.id.slice(0, 8)}: anonymous, none held by the server`
    );
    return [];
  }

  /**
   * Validates answers, calculates the total price (base + option modifiers), enforces capacity
   * limits, creates a Submission, and - if totalCents > 0 - returns a checkout URL.
   *
   * `visitorAddress` (a guest only, `clientAddress`): who a guest's PAID answer is counted against
   * in the per-visitor ceiling (PP5). Required for a guest who pays; ignored otherwise.
   */
  async submit(
    id: string,
    input: SubmitFormDto & SubmitClient,
    origin: SubmitOrigin = 'member',
    visitorAddress?: string
  ): Promise<SubmitOutcome> {
    const guest = origin === 'guest';
    // A guest names nobody, whatever reached this call: the row and the payment are written with
    // no account and no stored address, by construction rather than by each caller's care.
    if (guest) input = { ...input, userId: undefined };
    const form = await this.formRepo.findOne({ where: respondentFormWhere(id) });
    // A guest reaching a form that is not public is told it does not exist, as `getPublic` does.
    if (!form || (guest && !form.isPublic))
      throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!guest && input.userId) await this.assertRespondentReach(form, input.userId);

    assertFormOpen(form);
    assertAnswerSizes(input.answers);

    // Who a guest says they are, ONLY what the form asks (`guest-identity.ts`): every asked field
    // required, an unasked one refused, and a member carrying any of them refused - a member is
    // never asked. Judged before anything is written or issued.
    const guestIdentity = guestIdentityFor(
      askedGuestFields(form.guestFields),
      input,
      guest ? 'guest' : 'member',
      identityFormId(form)
    );

    // WHO ANSWERED, as the form chose to keep it (`respondent-identity.ts`): read from the account
    // NOW for a member of a named form, declared by whoever the form cannot read from one. Judged
    // before anything is written or issued, like the guest's identity above.
    const respondentIdentity = await this.respondentIdentityFor(form, input, guest);

    // A grid's answer is a map of rows, judged against the question's own rows and columns and
    // stripped of its empty rows - from here on, `answers` holds it in that form (D1).
    // A block takes no answer: a key naming one is dropped before anything below reads the answers.
    input = {
      ...input,
      answers: withNormalisedGridAnswers(
        form.items ?? [],
        withoutBlockAnswers(form.items, input.answers ?? {}, `submit ${formTag(form)}`)
      ),
    };

    // The files this answer cites: their SHAPE here, their ownership inside the transaction below
    // (`FormFilesService.attach`), where it is checked and taken in one write. A form that cannot
    // hold a file (an anonymous one, or a member with no account) never reaches `attach`. A guest's
    // file is claimed by its secret (`attachGuest`), on a public form that is not anonymous.
    const fileAnswers = fileAnswersOf(form.items ?? [], input.answers);
    if (fileAnswers.length > 0 && (form.anonymous || (!guest && !input.userId))) {
      this.logger.warn(
        `[FORMS] submit refused: a file answer on ${formTag(form)} without an account`
      );
      throw formRefusal(
        FORM_FILE_NEEDS_ACCOUNT,
        'This form cannot receive a file without an account.'
      );
    }

    // Answers keyed by the form's own question ids and nothing else (`answerSelections`); the size
    // checks above run over `input.answers` untouched, and so does the per-item loop below.
    const selections = answerSelections(form.items ?? [], input.answers ?? {});

    const facts = await this.factsFor(form, input.userId, selections);
    this.assertMaySubmit(form, facts);

    // What this submitter could actually see. Computed here for the first time: `dependsOn` had only
    // ever been evaluated in the browser, so a hidden question's answer was charged if a client sent
    // one, and - worse - `required` below was enforced on hidden questions, which made any required
    // conditional question unsubmittable for everyone the condition did not select.
    const visible = visibleItemIds(form.items ?? [], facts);
    const visibleAnswers: Record<string, string[]> = {};
    for (const [questionId, value] of Object.entries(selections)) {
      if (visible.has(questionId)) visibleAnswers[questionId] = value;
    }
    // An answer that decides a price names the question's own options and nothing else: an unknown
    // id would select no group and no supplement - the "everyone else" price - while reading as the
    // choice it names. Member and guest alike (`answer-options.ts`).
    assertDeclaredOptionAnswers(form.items ?? [], input.answers ?? {}, visible, form.priceMatrix);
    // What is STORED is what was priced: the answer to a question this submitter did not see was
    // neither charged nor required, so it is not kept either - it would read as a choice nobody
    // paid for. A question the form does not declare is kept as it always was.
    const declaredIds = new Set((form.items ?? []).map((item) => item.id));
    // THE SEATS, judged before the answers are settled: a menu per guest names one option per seat
    // (`guest-menu.ts`), so the answers cannot be judged without them.
    const { seats, seatNames } = parseSeatsRequest(form, input);
    // A short answer with a format is judged HERE, for a member and a guest alike, and stored in its
    // normalised spelling; a skipped optional question is stored as ABSENT, never as ""
    // (`answer-format-rules.ts`). A refusal is typed (`FORM_ANSWER_FORMAT_INVALID`), before any write.
    const storedAnswers = dropEmptyAnswers(
      settleAnswerFormats(
        form.items ?? [],
        settleAnswerNotes(
          form.items ?? [],
          settleGuestMenus(
            form.items ?? [],
            Object.fromEntries(
              Object.entries(input.answers ?? {}).filter(
                ([key]) => !declaredIds.has(key) || visible.has(key)
              )
            ),
            visible,
            seats
          ),
          visible
        ),
        visible
      )
    );
    const storedFileAnswers = fileAnswers.filter((file) => visible.has(file.itemId));
    /**
     * Ties the visible file answers to the stored submission, inside its transaction: a member's by
     * their account, a guest's by the claim the answer quotes. ONE function for every path that
     * stores a named answer - a guest's free answer returns early and must not skip it.
     */
    const attachAnswerFiles = async (
      manager: EntityManager,
      submission: Submission
    ): Promise<void> => {
      if (storedFileAnswers.length === 0) return;
      if (guest) {
        await this.formFiles.attachGuest(
          manager,
          submission,
          id,
          storedFileAnswers.map((file) => ({ ...file, claim: input.fileClaims?.[file.fileId] }))
        );
      } else {
        await this.formFiles.attach(manager, submission, id, input.userId!, storedFileAnswers);
      }
    };
    const { totalCents: quotedCents, lines } = this.priceAnswer(
      form,
      facts,
      visible,
      visibleAnswers,
      input.answers ?? {},
      storedAnswers,
      'submit'
    );
    // SEATS AND THE EARLY-BIRD (`seats-and-early-bird.ts`): judged here, ONCE, before anything is
    // written - the seats the form allows, and whether the early-bird instant has passed on the
    // DATABASE clock. What applied is frozen on the row, so a resume or a late payment never moves it.
    const earlyBirdPercent = earlyBirdAppliedPercent(
      form,
      form.earlyBirdEndsAt ? await this.beforeInstant(form.earlyBirdEndsAt) : false
    );
    const totalCents = applyAnswerFactors(quotedCents, { seats, earlyBirdPercent });
    // THE DEPOSIT, FROZEN WITH THE ANSWER (`form-instalments.ts`): what this answer owes at the send,
    // null when it is paid in one time (no plan, a guest, or a part under the provider's minimum). A
    // resume and the balance read this, never the form as edited since.
    const depositCents = guest ? null : depositFor(form, totalCents, seats);
    if (depositCents !== null) {
      this.logger.debug(
        `[FORMS] submit ${formTag(form)}: paid in two times, deposit ${depositCents} of ${totalCents} cents`
      );
    }
    if (seats > 1 || earlyBirdPercent !== null) {
      this.logger.debug(
        `[FORMS] submit ${formTag(form)}: quoted ${quotedCents} cents, seats=${seats} ` +
          `earlyBird=${earlyBirdPercent ?? 'none'} -> ${totalCents} cents`
      );
    }
    // What the price depends on NOW, kept with the row it prices (migration 166): an answer change
    // reads it, so a supplement removed later still locks its question here (`rowLockedItemIds`).
    const priceLockedItemIds = priceSnapshot(form);

    // C1+C2: the capacity check and the submission upsert are ONE transaction, serialised on the
    // form's row lock, so two concurrent requests cannot both pass the capacity check (C2) nor both
    // create a pending submission for the same user (C1 double-charge). It used to be REPEATABLE
    // READ with no lock, which prevents neither: two snapshots each count the seat as free and
    // each insert, a write skew that isolation level does not detect. READ COMMITTED is required
    // by the lock (`lockFormSeats`), and late payments (`markPaid`) queue on the same lock.
    // Reuse an existing pending submission to avoid double-charge, unless multiple submissions are
    // allowed (e.g. order forms where each submit is a new purchase). Only one still holding its
    // seat: a row past the hold is not counted below, so reviving it would take a seat the count
    // never saw, and it stays for the expiry job (and a late payment).
    const reuses = !form.anonymous && !guest && totalCents > 0 && !form.allowMultipleSubmissions;
    const liveRow = () =>
      ({
        where: livePendingWhere(id, { userId: input.userId }),
        order: { createdAt: 'DESC' },
      }) as const;

    // D2: the request a live row is waiting on is SETTLED at the provider before anything else is
    // issued for that row - cancelled, or found paid (then the person has paid and the retry stops
    // here). The row keeps naming that request until this is known: it is cleared in the
    // transaction below, after the answer, never before. A request that cannot be settled refuses
    // the retry (`PREVIOUS_PAYMENT_OPEN`) rather than leave two payable requests for one answer.
    const previous = reuses ? await this.submissionRepo.findOne(liveRow()) : null;
    // AN OLDER ROW OF THIS PERSON THAT MAY HOLD AN UNNAMED REQUEST (past its hold, naming none, an
    // order_ref recorded before its call - a failed or crashed issue): READ at Lydia before this
    // submit opens a second payment for the same person. Found paid it is recorded and this is
    // answered `alreadyPaid`; open or unreadable, `PREVIOUS_PAYMENT_UNVERIFIED`; free, the order_ref is
    // dropped and the submit goes on.
    // Deterministic from the rows, never from a callback that may have been lost.
    if (reuses && input.userId) {
      const paidId = await this.settleOlderUnnamedRows(id, input.userId, previous?.id);
      if (paidId) {
        // The caller's OWN live row is still settled (D2) before answering: its named request must
        // not stay payable beside the older payment just found made.
        if (previous) await this.settleOpenRequest(previous, form);
        return { submissionId: paidId, alreadyPaid: true };
      }
    }
    // ONE ANSWER PER PERSON, checked FIRST, before any side effect: an answer that already counts
    // refuses here, before the settle below cancels anything at Lydia. Repeated under the lock.
    const oneAnswer = !form.anonymous && !guest && !form.allowMultipleSubmissions && !!input.userId;
    if (oneAnswer) {
      await this.assertNoOtherAnswer(this.submissionRepo.manager, id, input.userId!, previous?.id);
    }
    // THE RETRY CLAIMS THE ROW BEFORE IT CANCELS (`claimRetrySettle`): the cancel at Lydia makes Lydia
    // call back, and a success page still open in another tab polls the request dead
    // (`confirmPayment`); both are release paths that REFUSE a claimed row, so neither frees the seat
    // this retry is about to re-use. Cleared by the transaction below, or by any refusal on the way.
    let retryClaim: string | null = null;
    const dropRetryClaim = async (why: string) => {
      if (retryClaim)
        await this.releaseCashSwitchClaim(previous!.id, retryClaim, why, 'submit retry');
      retryClaim = null;
    };
    if (previous) {
      retryClaim = await this.claimRetrySettle(previous, form);
      let settled: 'free' | 'paid';
      try {
        settled = await this.settleOpenRequest(previous, form);
      } catch (err: unknown) {
        await dropRetryClaim('the previous request could not be settled');
        throw err;
      }
      if (settled === 'paid') {
        // `markPaid` cleared the claim with the payment; this covers a write that did not.
        await dropRetryClaim('the previous request was paid');
        return { submissionId: previous.id, alreadyPaid: true };
      }
    }
    // A form that grants a tier takes money for it: refused here, before anything new is opened,
    // when it is not a rise over the tier held - the boutique's rule and codes. AFTER the settle,
    // so a person whose earlier request was in fact paid (and whose grant now makes the tier "held")
    // is answered `alreadyPaid`, never a 409 for the payment they already made.
    if (totalCents > 0) {
      await this.assertGrantedTierIsARise(form, input.userId).catch(async (err: unknown) => {
        await dropRetryClaim('the granted tier is not a rise');
        throw err;
      });
    }

    // An editor who took ONLINE payment off (a cash-only form) is refused an online answer before
    // anything is written; a form that accepts it but whose association cannot collect is refused
    // further down by the readiness check, as before (`payment-offer.ts`).
    if (
      totalCents > 0 &&
      !(form.allowCashPayment && input.paymentMethod === 'cash') &&
      !acceptsOnline(form)
    ) {
      this.logger.log(`[Forms] online answer refused on ${formTag(form)}: online not offered`);
      await dropRetryClaim('online payment is not offered');
      throw new ConflictException({
        statusCode: 409,
        code: FORM_ONLINE_PAYMENT_NOT_OFFERED,
        message: 'This form is paid in cash only.',
      });
    }
    // A guest who pays ONLINE leaves for Lydia and comes back with no session: the receipt, minted
    // here and stored hashed on the row, is what its return page shows instead (`guest-receipt.ts`).
    // Cash needs none - the guest reads the reference at once, on the page that sent the answer.
    const receipt =
      guest && totalCents > 0 && !(form.allowCashPayment && input.paymentMethod === 'cash')
        ? newGuestReceipt()
        : null;
    // A guest's PAID answer waits for its money while holding a seat, online or in cash: it names
    // who is waiting, so one visitor cannot hold more than the ceiling (PP5, `guest-visitor.ts`).
    let visitorKey: string | null = null;
    if (guest && totalCents > 0) {
      if (!visitorAddress) {
        await dropRetryClaim('a guest paid answer has no visitor address');
        throw new Error(`guest paid answer on form ${id} reached submit without a visitor address`);
      }
      visitorKey = guestVisitorKey(id, visitorAddress);
    }

    let savedSubmission!: Submission;
    // An anonymous answer is held for its batch: it has no submission id to hand back.
    let heldAnswer = false;
    // A NEW named answer was stored (a member's, a guest's) - the usage dashboard's "forms answered"
    // (docs/wiki/usage-dashboard.md). A retry that re-uses its pending payment row is the same answer,
    // and is not counted again. AN ANONYMOUS ANSWER IS NOT COUNTED: it keeps only its week (owner,
    // 2026-11-22, migration 181), and a daily total would date it to the day again.
    let answered = false;
    // THE WAITING LIST (`waitlist.ts`): a member whose page asked to join it, on a form where it
    // applies, waits in line instead of being refused when every place is taken.
    const mayWait =
      waitlistApplies(form) && !guest && !!input.userId && input.joinWaitlist === true;
    let joinsWaitlist = false;
    // Promoted under THIS transaction's lock, told after its commit.
    let promotedHere: PromotedAnswer[] = [];
    try {
      await this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
        // The association BEFORE the form: the lock order its delete takes (association first).
        await this.assertAssociationLiveUnderLock(manager, form, 'submit');
        await lockFormSeats(manager, id);
        // THE SEATS ARE JUDGED AGAINST THE FORM AS IT IS UNDER THE LOCK: the one read before this
        // transaction may predate a save that lowered the capacity (which takes the same lock and
        // refuses a capacity under a waiting party), and a party joining on that stale read would be
        // a waiting row the line could never promote.
        // A single seat always fits a capacity of at least one, so only a party is re-judged.
        if (seats > 1) {
          const lockedForm = await manager.findOne(Form, {
            where: { id },
            select: { id: true, maxSeatsPerAnswer: true, maxSubmissions: true },
          });
          if (lockedForm) parseSeatsRequest(lockedForm, input);
          else throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
        }
        // A NEW ANSWER NEVER TAKES A FREED PLACE AHEAD OF THE QUEUE: the first in line is promoted into
        // every free place BEFORE this answer's seat is counted, under the same lock (a hold that
        // lapsed before the expiry job said so is such a place).
        if (form.maxSubmissions && !form.anonymous) {
          promotedHere = await promoteFromWaitlist(
            manager,
            id,
            'submit',
            this.logger,
            this.onlineCollects
          );
        }

        // Looked up BEFORE the capacity check: the row already holds this person's seat, so a retry
        // on a form it filled is a retry, not a new answer - it used to be refused as "Form is full".
        let existingPending: Submission | null = null;
        if (previous) {
          // The row whose request was settled above, re-read under its lock. It must still name that
          // request (anything else is a concurrent submit issuing its own). It may have LEFT
          // `pending` meanwhile: Lydia calls `cancel_url` for the request this retry cancelled, and
          // that report names the row's request, so it cancels the row - a cancel this retry caused
          // and now takes back. A row that left `pending` holds no seat, so the capacity check runs.
          existingPending = await manager.findOne(Submission, {
            where: { id: previous.id },
            lock: { mode: 'pessimistic_write' },
          });
          if (
            !existingPending ||
            !['pending', 'cancelled', 'expired'].includes(existingPending.paymentStatus) ||
            existingPending.paymentRequestId !== previous.paymentRequestId ||
            existingPending.stripeSessionId !== previous.stripeSessionId ||
            // A switch to cash claims it (`claimCashSwitch`): that switch decides the row. This
            // retry's OWN claim (`claimRetrySettle`) is the one claim it may find.
            (!!existingPending.cashSwitchClaimId &&
              existingPending.cashSwitchClaimId !== retryClaim)
          ) {
            throw this.previousPaymentOpen(
              previous.id,
              'the row changed while its request was being settled'
            );
          }
        } else if (reuses) {
          const concurrent = await manager.findOne(Submission, {
            ...liveRow(),
            lock: { mode: 'pessimistic_write' },
          });
          if (concurrent) {
            throw this.previousPaymentOpen(
              concurrent.id,
              'a concurrent submit is issuing its request'
            );
          }
        }
        // The AUTHORITATIVE one-answer check, under the form lock (the one before the settle above
        // only spares a provider call): the row this retry reuses is excluded by id.
        if (oneAnswer)
          await this.assertNoOtherAnswer(manager, id, input.userId!, existingPending?.id);

        const holdsSeat =
          !!existingPending &&
          (await manager.count(Submission, {
            where: livePendingWhere(id, { id: existingPending.id }),
          })) > 0;

        // The seats this answer must still FIND: all of them, or - a retry whose row already holds
        // its seats - only the extra ones it now asks for.
        const heldSeats = holdsSeat && existingPending ? Number(existingPending.seats) : 0;
        const extraSeats = seats - heldSeats;
        if (form.maxSubmissions && extraSeats > 0) {
          // An anonymous answer waiting for its batch holds its place like a stored one.
          // The live holds of OTHER people count as taken; this person's own is their seat.
          const count =
            (await countSeatsTaken(manager, id, input.userId)) +
            (form.anonymous ? await heldAnswerCount(manager, id) : 0);
          // SEATS LEFT OVER BEHIND A HEAD THAT DOES NOT FIT ARE THE HEAD'S (`waitlist.ts`): while anybody
          // waits, a newcomer joins the line even if its own seats would fit, or a stream of small
          // answers would keep the head from ever finding all of its seats.
          const someoneWaits =
            !holdsSeat &&
            !form.anonymous &&
            (await manager.count(Submission, { where: { formId: id, paymentStatus: WAITING } })) >
              0;
          if (someoneWaits || !seatsFit(count, extraSeats, form.maxSubmissions)) {
            // A row that already holds seats never trades them for a place in line.
            if (!mayWait || holdsSeat) throw formRefusal(FORM_FULL, 'Form is full');
            joinsWaitlist = true;
            this.logger.log(
              `[WAITLIST] submit on ${formTag(form)}: ${seats} seat(s) do not fit (${count}/${form.maxSubmissions}) - the answer joins the waiting list`
            );
          }
        }
        // A QUOTA PER OPTION (`option-quota.ts`), read under the same lock as the seats: the row a
        // retry reuses is excluded, so a person never counts against their own earlier pick.
        await assertOptionPlaces(manager, id, form.items ?? [], storedAnswers, {
          seats,
          exceptSubmissionId: existingPending?.id ?? null,
        });
        // The person's own seat hold is spent by their answer, in this transaction: the answer takes
        // the seat the hold kept (a refusal below rolls the delete back with it).
        if (input.userId && !guest && !form.anonymous && form.maxSubmissions) {
          await manager.query(`DELETE FROM form_seat_holds WHERE "formId" = $1 AND "userId" = $2`, [
            id,
            input.userId,
          ]);
        }
        // PP5, under the form lock like the capacity count: two submits from one visitor queue here,
        // so the fourth sees the three before it. Counted from the rows that still WAIT - an online
        // answer within its hold, a cash one not yet validated - so a paid, cancelled or expired one
        // frees its place in the ceiling with no job having run.
        if (visitorKey) {
          const waiting = await manager.count(Submission, {
            where: [
              livePendingWhere(id, { guestVisitorKey: visitorKey }),
              { formId: id, guestVisitorKey: visitorKey, paymentStatus: 'pending_cash' },
            ],
          });
          if (waiting >= GUEST_PENDING_CEILING) {
            this.logger.warn(
              `[Forms] guest answer refused on ${formTag(form)}: this visitor already has ` +
                `${waiting} answers waiting for payment (ceiling ${GUEST_PENDING_CEILING})`
            );
            throw new HttpException(
              {
                statusCode: 429,
                code: GUEST_PENDING_LIMIT,
                message: `This visitor already has ${GUEST_PENDING_CEILING} answers waiting for payment on this form. Pay or let one expire first.`,
              },
              HttpStatus.TOO_MANY_REQUESTS
            );
          }
        }

        // A guest's FREE answer, and every anonymous answer. A guest who owes money takes the paid
        // path below with no account (`userId` null), like a member's: the payer is the e-mail they
        // typed for Lydia, never stored (decision PP2).
        if (form.anonymous || (guest && totalCents === 0)) {
          if (!guest && !input.userId) {
            throw formRefusal(FORM_SIGN_IN_REQUIRED, 'Sign in to answer this form.');
          }
          // An option supplement could still charge on an anonymous form saved free; a charge would
          // need the payer, which is the one thing an anonymous answer promised not to keep.
          if (totalCents > 0) {
            throw new BadRequestException(formAreaRefusal('FORM_ANONYMOUS_CHARGE_REFUSED'));
          }
          // The registry insert refuses a second answer from the same account, in this transaction.
          // The answer itself is not written beside it: it waits for its batch (below). A guest is
          // never in the registry: a public form takes several answers, and there is no account.
          if (!guest && !form.allowMultipleSubmissions) {
            const inserted: unknown[] = await manager.query(
              `INSERT INTO form_respondents ("formId", "userId") VALUES ($1, $2)
             ON CONFLICT DO NOTHING RETURNING "formId"`,
              [id, input.userId]
            );
            if (inserted.length === 0) {
              throw new ConflictException({
                statusCode: 409,
                code: ALREADY_ANSWERED,
                message: 'You have already answered this form.',
              });
            }
          }
          if (form.anonymous) {
            // An anonymous form never asks a name or an e-mail (`FORM_ANONYMOUS_GUEST_IDENTITY`), so
            // there is none to drop here; one reaching this line is a broken save rule, not an answer.
            if (
              Object.values(guestIdentity).some((value) => value !== null && value !== undefined)
            ) {
              throw new Error(
                `guest identity reached the anonymous answer path on ${formTag(form)}`
              );
            }
            // The answer waits for its batch and moves into `submissions` with the others of this
            // form, in one write of its own (`anonymous-answer-batches.ts`): nothing stored pairs it
            // with the registry row above. Released after this transaction, below.
            await holdAnonymousAnswer(manager, {
              formId: id,
              answers: storedAnswers,
              lines,
              priceLockedItemIds,
              respondentIdentity,
            });
            heldAnswer = true;
            return;
          }
          // A guest on a form that is NOT anonymous keeps its real time: the manager was promised no
          // forgetting, and the answer carries no account for a clock to re-join.
          savedSubmission = await manager.save(
            manager.create(Submission, {
              formId: id,
              userId: null,
              ...guestIdentity,
              respondentIdentity,
              answers: storedAnswers,
              lines,
              priceLockedItemIds,
              seats,
              seatNames,
              earlyBirdPercent,
              totalPaid: 0,
              paymentStatus: 'free',
              paymentMethod: null,
              cashExpiresAt: null,
            })
          );
          answered = true;
          await attachAnswerFiles(manager, savedSubmission);
          return;
        }

        if (joinsWaitlist) {
          // IN LINE: no seat, no payment asked now - the method the member chose is kept for the
          // promotion (cash, or online), and the arrival order is taken under this lock. A row this
          // retry reuses (its request settled above, its hold over) joins the line itself.
          const order = await nextWaitlistOrder(manager, id);
          const waiting = {
            answers: storedAnswers,
            lines,
            priceLockedItemIds,
            seats,
            seatNames,
            earlyBirdPercent,
            depositCents,
            respondentIdentity,
            totalPaid: totalCents,
            paymentStatus: WAITING,
            paymentMethod:
              totalCents > 0 && form.allowCashPayment && input.paymentMethod === 'cash'
                ? 'cash'
                : null,
            paymentRequestId: null,
            stripeSessionId: null,
            // The request ids go, so the order_ref and Business that named an EARLIER attempt go
            // with them: a stored order_ref must only ever come from the CURRENT attempt's `intend`.
            lydiaOrderRef: null,
            // A retry's claim (`claimRetrySettle`) ends with the settle it protected.
            cashSwitchClaimId: null,
            lydiaVendorToken: null,
            paymentCancelOrigin: null,
            waitlistOrder: order,
          };
          // A new row is a new answer (counted like any other); a reused one was counted already.
          answered = !existingPending;
          savedSubmission = existingPending
            ? await manager.save(Object.assign(existingPending, waiting))
            : await manager.save(
                manager.create(Submission, {
                  formId: id,
                  userId: input.userId ?? null,
                  ...guestIdentity,
                  cashExpiresAt: null,
                  ...waiting,
                })
              );
          this.logger.log(
            `[WAITLIST] ${savedSubmission.id.slice(0, 8)} waits on ${formTag(form)} (order ${order})`
          );
        } else if (existingPending) {
          existingPending.answers = storedAnswers;
          // The retry's lines replace the old ones with its answer: the row says what THIS request charges.
          existingPending.lines = lines;
          existingPending.priceLockedItemIds = priceLockedItemIds;
          // The retry is a new submit: its seats and its early-bird are judged again with it.
          existingPending.seats = seats;
          existingPending.seatNames = seatNames;
          existingPending.earlyBirdPercent = earlyBirdPercent;
          existingPending.depositCents = depositCents;
          // The retry is a new submit: what it carries of the respondent is read again with it.
          existingPending.respondentIdentity = respondentIdentity;
          existingPending.totalPaid = totalCents;
          // Its old request is settled (above), so the row stops naming it: a late report about it
          // changes nothing (`cancelPendingSubmission`). The new request's ids are written once the
          // provider answers; until then the row names NO request, which is what makes a concurrent
          // retry refuse instead of issuing a third one (`settleOpenRequest`).
          existingPending.paymentRequestId = null;
          existingPending.stripeSessionId = null;
          // With the ids, the order_ref and Business of that old request (see `intend`).
          existingPending.lydiaOrderRef = null;
          existingPending.lydiaVendorToken = null;
          existingPending.paymentStatus = 'pending';
          existingPending.paymentCancelOrigin = null;
          // The retry's claim ends with the settle it protected: the row names no request now.
          existingPending.cashSwitchClaimId = null;
          savedSubmission = await manager.save(existingPending);
          // A new payment request is about to be issued for this row, so its hold restarts with it,
          // on the database clock like every other read of it (`seat-hold.ts`).
          await manager.update(Submission, existingPending.id, {
            paymentRequestedAt: () => 'now()',
          });
          this.logger.debug(
            `[Forms] submit reuses pending submission ${existingPending.id}: its hold restarts`
          );
        } else {
          const submission = manager.create(Submission, {
            formId: id,
            userId: input.userId ?? null,
            ...guestIdentity,
            respondentIdentity,
            answers: storedAnswers,
            lines,
            priceLockedItemIds,
            seats,
            seatNames,
            earlyBirdPercent,
            depositCents,
            totalPaid: totalCents,
            paymentStatus: totalCents > 0 ? 'pending' : 'free',
            paymentMethod: null,
            cashExpiresAt: null,
            guestReceiptHash: receipt?.hash ?? null,
            guestVisitorKey: visitorKey,
          });
          savedSubmission = await manager.save(submission);
          answered = true;
        }
        await attachAnswerFiles(manager, savedSubmission);
      });
    } catch (e: unknown) {
      // The transaction rolled back: the row is the payer's again, its claim ends with this refusal.
      await dropRetryClaim('the retry transaction was refused');
      // A refusal after the promotion above rolled it back with the answer: the places it filled are
      // free again with people waiting, so they are promoted now, in a transaction of their own.
      if (promotedHere.length > 0) {
        this.logger.log(
          `[WAITLIST] submit on ${formTag(form)} refused after promoting ${promotedHere.length} - promoted again on its own`
        );
        // NOT A SILENT SWALLOW: `promoteWaitlist` logs every failure at ERROR before it throws, so
        // this catch only keeps the refusal `e` as what this caller is answered; the place then
        // waits for the form's next capacity event.
        await this.promoteWaitlist(id, 'submit').catch(() => undefined);
      }
      throw e;
    }
    if (answered) void this.usage?.count('forms');
    await this.tellPromoted(promotedHere);

    if (joinsWaitlist) {
      const rank = await waitlistRank(this.submissionRepo.manager, savedSubmission);
      this.logger.log(
        `[WAITLIST] ${savedSubmission.id.slice(0, 8)} on ${formTag(form)}: rank ${rank} at submit`
      );
      return { submissionId: savedSubmission.id, waiting: true, waitlistRank: rank };
    }

    if (heldAnswer) {
      // The batch this answer completes is released in a transaction of its OWN, never the one that
      // wrote the registry row. The answer is already safe: a failure here leaves the batch waiting,
      // and the next submit, the close, a manager's read or the hourly sweep releases it.
      try {
        await releaseHeldAnswers(this.submissionRepo.manager, id);
      } catch (e) {
        this.logger.error(
          '[FORMS] an anonymous batch could not be released after a submit; it stays held for the next release',
          e
        );
      }
      // No id: the answer is not a submission yet, and an id handed out now would be one more
      // thing that pairs the request with the row its batch writes later.
      this.logger.debug('[FORMS] an anonymous answer is held for its batch');
      return { held: true as const };
    }

    // Cash payment shortcut - skip the online checkout entirely
    if (totalCents > 0 && form.allowCashPayment && input.paymentMethod === 'cash') {
      const now = new Date();
      const cashExpiresAt =
        form.cashPaymentExpiryDays != null
          ? new Date(now.getTime() + form.cashPaymentExpiryDays * 24 * 60 * 60 * 1000)
          : null;
      // The one notice before the hold expires (`cash-reminder.ts`): owed to a member only - a
      // guest has no account to be told on.
      const cashReminderDue =
        cashExpiresAt && savedSubmission.userId ? cashReminderDueAt(cashExpiresAt, now) : null;
      savedSubmission.paymentStatus = 'pending_cash';
      savedSubmission.paymentMethod = 'cash';
      savedSubmission.cashExpiresAt = cashExpiresAt;
      // Named columns, never a whole-entity save: the entity still carries the
      // `paymentRequestedAt` read before the transaction rewrote it, and would write it back.
      await this.submissionRepo.update(savedSubmission.id, {
        paymentStatus: 'pending_cash',
        paymentMethod: 'cash',
        cashExpiresAt,
        cashReminderDueAt: cashReminderDue,
      });
      this.logger.log(`[Forms] Cash payment pending for submission ${savedSubmission.id}`);
      return {
        submissionId: savedSubmission.id,
        cashPayment: true,
        ...(guest ? { reference: guestReference(savedSubmission.id) } : {}),
      };
    }

    if (totalCents > 0) {
      // The deposit when the answer is paid in two times, else the whole total (`amountDueNow`).
      return this.issueOnlineRequest(form, savedSubmission.id, depositCents ?? totalCents, {
        issuedFor: 'submit',
        part: depositCents !== null ? 'deposit' : undefined,
        guest,
        receiptToken: receipt?.token ?? null,
        userId: input.userId,
        // A guest's e-mail, when the form asked for it, IS the payer address: typed once.
        payerEmail: guestPayerEmail(guestIdentity, input.payerEmail),
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
      });
    }

    return { submissionId: savedSubmission.id };
  }

  /**
   * Across the review cohort's boundary nothing is submitted or bought: a review account answers
   * only its own associations' forms, and nobody answers a review account's personal form
   * (review-cohort-reach.ts, review-cohort.ts). A submit and a payment resume both ask it.
   */
  private async assertRespondentReach(form: Form, userId: string): Promise<void> {
    if (form.associationId) {
      await assertReviewerReachesAssociation(
        this.formRepo.manager,
        userId,
        form.associationId,
        'form submission'
      );
    } else if (!sameSideOfReviewCohort(userId, form.ownerId)) {
      this.logger.log(
        `[REVIEW_COHORT] form submission refused: ${formTag(form)} across the boundary`
      );
      throw new ReviewCohortBoundaryException();
    }
  }

  /**
   * PAYS A RELEASED ANSWER AGAIN: a NEW Lydia request for the SAME answer, whose payment was
   * cancelled, declined or expired (`payment-resume.ts`). The answer keeps its row, its answers and
   * its amount (`totalPaid`, what was quoted at submit); only the request is new.
   *
   * NEVER TWO PAYABLE REQUESTS FOR ONE ANSWER, from durable state and from Lydia's own word:
   * - the OLD request is settled at Lydia FIRST (`settleOpenRequest`, D2): cancelled or read dead,
   *   it can never be paid again; read PAID, the answer is recorded paid (`markPaid`, decided by
   *   capacity like any late payment) and NO new request is issued (`alreadyPaid`);
   * - under the form lock the row must still be the one read - same status, same request ids - and
   *   is then moved to `pending` naming NO request, its hold restarted: a second click (another
   *   tab, a double tap) reads it `pending` within its hold and is refused `PAYMENT_IN_PROGRESS`;
   * - a late callback about the old request names an id the row no longer holds: a cancel is
   *   ignored (`cancelPendingSubmission`), a confirm reads the row's OWN new request.
   *
   * The seat is judged as a fresh submit judges it: the form open, one answer per person, and the
   * capacity counted under the form lock with `seatHoldingWhere` (the row itself holds none).
   */
  async resumePayment(
    submissionId: string,
    callerId: string,
    input: { payerEmail?: string; successUrl?: string; cancelUrl?: string }
  ): Promise<SubmitOutcome> {
    this.logger.debug(`[Forms] resumePayment ${submissionId} by ${callerId.slice(0, 8)}`);
    const row = await this.submissionRepo.findOne({ where: { id: submissionId } });
    // Another person's answer, or a guest's, is not told apart from a missing one.
    if (!row || !row.userId || row.userId !== callerId) {
      throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    }
    const form = await this.formRepo.findOne({ where: respondentFormWhere(row.formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    // Whether a `pending` row still holds its seat: the one clock, the database's, read from the row.
    const holdLive = livePendingWhere(form.id, { id: submissionId });
    // Whether the request the row names can be settled: its Business and order_ref are never read
    // by default.
    const business = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: { id: true, lydiaVendorToken: true, lydiaOrderRef: true },
    });
    const settleable = oldRequestSettleable(
      {
        ...row,
        lydiaVendorToken: business?.lydiaVendorToken ?? null,
        lydiaOrderRef: business?.lydiaOrderRef ?? null,
      },
      !!form.associationId
    );
    // An anonymous form keeps no payer, and a form taking several answers is never offered a resume
    // (`check` offers nothing there): the route refuses what the page never shows.
    const refusal =
      form.anonymous || form.allowMultipleSubmissions
        ? PAYMENT_NOT_RESUMABLE
        : resumeRowRefusal(
            row,
            (await this.submissionRepo.count({ where: holdLive })) > 0,
            settleable
          );
    if (refusal) throw this.resumeRefused(submissionId, row.paymentStatus, refusal);
    // A row naming no request but holding an order_ref (`intend`): its issuing call may have left
    // a payable request - after a failure, or a crash between the call and the write that names
    // it. READ at Lydia BEFORE any guard below can refuse: a payment found made is recorded
    // whatever the form's window, audience or price say now (`markPaid`'s late-payment rules), never
    // refused into a charge nothing records.
    if (!row.paymentRequestId && !row.stripeSessionId && business?.lydiaOrderRef) {
      if (
        (await this.settleIssueUnknown(
          row,
          business.lydiaOrderRef,
          business.lydiaVendorToken ?? ''
        )) === 'paid'
      ) {
        return { submissionId, alreadyPaid: true };
      }
    }
    // The guards come AFTER that read: they refuse a member the form no longer admits, never a
    // payment already made.
    await this.assertRespondentReach(form, callerId);
    // A promoted answer owing its payment is a REGISTRATION already (`waitlist.ts`): like a payment
    // in progress when the form closes, it is paid whatever the window says now.
    if (row.paymentStatus !== PAYMENT_DUE) assertFormOpen(form);
    // An answer given since (a fresh submit after this one was released) refuses BEFORE anything is
    // cancelled at Lydia. Repeated under the lock.
    await this.assertNoOtherAnswer(this.submissionRepo.manager, form.id, callerId, row.id);
    if (!acceptsOnline(form)) {
      this.logger.log(`[Forms] resume refused on ${formTag(form)}: online not offered`);
      throw new ConflictException({
        statusCode: 409,
        code: FORM_ONLINE_PAYMENT_NOT_OFFERED,
        message: 'This form is paid in cash only.',
      });
    }
    // Who may answer, and at what price, judged NOW and before anything is cancelled at Lydia.
    await this.assertResumeQuote(form, row, callerId, 'resume');
    // THE CAPACITY IS DECIDED BEFORE ANYTHING IS CANCELLED AT LYDIA: a refusal after the settle would
    // have spent the payer's open request for nothing. An answer that holds its OWN seat (a live
    // pending one, a promoted one within its hold) needs no free one. Advisory here; repeated under
    // the lock below, which stays the decision.
    // Read here for the advisory refusals; the locked decision READS IT AGAIN on the database clock (a
    // hold that lapsed during the settle re-enters the count, quota and capacity).
    // Read for EVERY form (the option's places need it too, not only the cap).
    const holdsOwnSeat =
      (await this.submissionRepo.count({ where: holdLive })) > 0 ||
      (await this.submissionRepo.count({
        where: livePaymentDueWhere(form.id, { id: submissionId }),
      })) > 0;
    // Both refusals below yield to a payment the open request may already hold
    // (`paidBeforeFullRefusal`): the settle speaks first, never "no place left" over money paid.
    try {
      if (form.maxSubmissions && !holdsOwnSeat) {
        const taken = await this.submissionRepo.manager.transaction('READ COMMITTED', (m) =>
          countSeatsTaken(m, form.id, callerId)
        );
        if (!seatsFit(taken, Number(row.seats), form.maxSubmissions)) {
          this.logger.log(
            `[Forms] resumePayment ${submissionId} refused before settling: ${formTag(form)} is full (${taken}/${form.maxSubmissions})`
          );
          throw formRefusal(FORM_FULL, 'Form is full');
        }
      }
      // The option's places, judged BEFORE the settle too (the one door, `option-quota.ts`). A row that
      // holds its own seat already counts: a quota lowered since is no refusal of it.
      if (!holdsOwnSeat) {
        await assertRowReenters(
          this.submissionRepo.manager,
          form.id,
          form.items ?? [],
          row,
          'resume'
        );
      }
    } catch (refusal: unknown) {
      if (await this.paidBeforeFullRefusal(row, form, refusal)) {
        return { submissionId, alreadyPaid: true };
      }
    }
    // The old request, settled at Lydia before anything new exists. A row naming none (its request
    // was never issued, `releaseUnissuedRow`) has nothing payable to settle - unless it holds an
    // order_ref, read above (`settleIssueUnknown`).
    if (row.paymentRequestId || row.stripeSessionId) {
      if (row.paymentStatus === 'pending') {
        // The payer left Lydia's page with the request open: this retry cancels it (or finds it paid).
        this.logger.log(
          `[Forms] resumePayment ${submissionId}: retry over a request still open within its hold, settling it first`
        );
      }
      const settled = await this.settleOpenRequest(row, form);
      if (settled === 'paid') {
        this.logger.log(
          `[Forms] resumePayment ${submissionId}: the previous request was paid - no new request`
        );
        return { submissionId, alreadyPaid: true };
      }
    }
    // After the settle, as in `submit`: a payment found made is answered `alreadyPaid`, never refused.
    await this.assertGrantedTierIsARise(form, callerId);

    let promotedHere: PromotedAnswer[] = [];
    try {
      await this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
        await this.assertAssociationLiveUnderLock(manager, form, 'submit');
        await lockFormSeats(manager, form.id);
        // A promoted answer still within its hold, or a pending one whose request is retried within
        // its hold, holds its OWN seat: it needs no free one (counting it would refuse the row
        // against itself).
        // The hold judged AGAIN, on the database's clock and under the lock: the settle above can
        // outlast it, and a seat that lapsed during the call to Lydia re-enters the count like any
        // released row - the form's capacity AND the option's places are asked again below. A hold
        // read once before the call and reused here would let it re-enter over a full quota.
        const ownSeat =
          (await manager.count(Submission, { where: holdLive })) > 0 ||
          (await manager.count(Submission, {
            where: livePaymentDueWhere(form.id, { id: submissionId }),
          })) > 0;
        if (holdsOwnSeat && !ownSeat) {
          this.logger.log(
            `[Forms] resumePayment ${submissionId}: its hold lapsed during the settle - it asks for a place again`
          );
        }
        // As in `submit`: the first in line takes every free place BEFORE this answer counts one.
        if (form.maxSubmissions && !ownSeat) {
          promotedHere = await promoteFromWaitlist(
            manager,
            form.id,
            'resume',
            this.logger,
            this.onlineCollects
          );
        }
        const locked = await manager.findOne(Submission, {
          where: { id: submissionId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
        // The row the settle was about, unchanged: another resume (or a callback) moved it otherwise.
        // ...or a switch to cash claims it (`claimCashSwitch`): that switch is the payment in progress.
        const changed =
          locked.paymentRequestId !== row.paymentRequestId ||
          locked.stripeSessionId !== row.stripeSessionId ||
          locked.paymentCancelOrigin !== row.paymentCancelOrigin ||
          !!locked.cashSwitchClaimId;
        // The ids are checked unchanged just below, so the request's Business read above still holds.
        const lockedRefusal = resumeRowRefusal(
          locked,
          (await manager.count(Submission, { where: holdLive })) > 0,
          settleable
        );
        if (lockedRefusal || changed) {
          throw this.resumeRefused(
            submissionId,
            locked.paymentStatus,
            lockedRefusal ?? PAYMENT_IN_PROGRESS
          );
        }
        await this.assertNoOtherAnswer(manager, form.id, callerId, submissionId);
        // The capacity, as a fresh submit counts it: this row holds no seat, so it needs one free -
        // unless it is a promoted answer within its hold, whose seat is its own.
        if (form.maxSubmissions && !ownSeat) {
          const count = await countSeatsTaken(manager, form.id, callerId);
          if (!seatsFit(count, Number(locked.seats), form.maxSubmissions)) {
            this.logger.log(
              `[Forms] resumePayment ${submissionId} refused: ${formTag(form)} is full (${count}/${form.maxSubmissions})`
            );
            throw formRefusal(FORM_FULL, 'Form is full');
          }
        }
        // The row re-enters the count of an option's places (`option-quota.ts`, the one door): a
        // promoted answer within its hold or a live pending one already counts, so only a released
        // row asks. Capped or not.
        if (!ownSeat) await assertRowReenters(manager, form.id, form.items ?? [], locked, 'resume');
        // Pending, naming NO request until Lydia answers (what a concurrent caller refuses on), and
        // its hold restarted on the database clock. Named columns, never a whole-entity save.
        await manager.update(Submission, submissionId, {
          paymentStatus: 'pending',
          paymentRequestId: null,
          stripeSessionId: null,
          // The order_ref and Business of the request just settled go with its ids: a stored
          // order_ref on a row naming no request is the CURRENT attempt's, and only that.
          lydiaOrderRef: null,
          lydiaVendorToken: null,
          paymentSettledBy: null,
          paymentCancelOrigin: null,
          paymentRequestedAt: () => 'now()',
        });
        this.logger.log(
          `[Forms] resumePayment ${submissionId}: ${locked.paymentStatus} -> pending, a new request is issued`
        );
      });
    } catch (e: unknown) {
      // A refusal after the promotion rolled it back: the places are promoted again on their own.
      // NOT A SILENT SWALLOW: `promoteWaitlist` logs every failure at ERROR before it throws, so
      // this catch only keeps the refusal `e` as what this caller is answered.
      if (promotedHere.length > 0) {
        await this.promoteWaitlist(form.id, 'resume').catch(() => undefined);
      }
      throw e;
    }
    await this.tellPromoted(promotedHere);

    // A resume asks what the row's plan owes NOW (`amountDueNow`): the deposit of an answer paid in two
    // times, never its whole total.
    return this.issueOnlineRequest(form, submissionId, amountDueNow(row), {
      issuedFor: 'resume',
      part: row.depositCents !== null ? 'deposit' : undefined,
      guest: false,
      receiptToken: null,
      userId: callerId,
      payerEmail: input.payerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    });
  }

  /**
   * "PAYER EN DIRECT": THE SAME ANSWER, WHOSE CARD PAYMENT FAILED, NOW WAITS FOR CASH (owner decision
   * of 2026-11-23, `payment-cash-switch.ts`). The answer keeps its row, its answers and its amount;
   * it moves to `pending_cash`, which the association validates by hand like any cash answer, and
   * holds its seat until the form's cash deadline exactly as a direct cash answer does (the hourly
   * job expires it, the member is told once before - `cash-reminder.ts`).
   *
   * NO DOUBLE PAYMENT, from Lydia's own word and before anything moves: the online request the row
   * names is SETTLED first (`settleRequestAtProvider`, D2) - cancelled, or read dead, it can never be
   * paid; read PAID, the answer is recorded paid online (`markPaid`) and nothing is switched
   * (`alreadyPaid`); open or unreadable, the switch is refused `PREVIOUS_PAYMENT_OPEN`. Under the
   * lock the row must be the one read (`switchReplayOrRefusal`), so a switch never lands on a row
   * another path is about to hand to Lydia. The row KEEPS naming its request afterwards: the trace
   * a confirmation that should never come is matched against.
   *
   * NO DATABASE LOCK IS HELD ACROSS THE CALL TO LYDIA (review of #4019: a lock held for a provider
   * call convoys every writer of the form and can exhaust the pool). A row still within its hold -
   * the one whose seat a release would take - is CLAIMED first, durably (`cashSwitchClaimId`, a
   * short row-locked write): the release paths (Lydia's cancel callback, the return poll, the
   * reconciliation's release) and a resume or a submit's retry REFUSE a claimed row, so the cancel
   * this switch makes cannot release the seat before the row moves. The call is then made with no
   * lock held, and one short transaction (association, form, row - the order every path takes)
   * finishes: the seat KEPT when the hold still runs at the wall clock (`livePendingAtClockWhere`),
   * else re-taken with the capacity check a submit makes (`FORM_FULL`). Every outcome clears the
   * claim; a claim a crash leaves ends with the row's hold (`expireStalePendingPayments` expires the
   * row and clears it), or sooner on the next press, which re-drives it. A row already released
   * (`expired`, `cancelled`) holds no seat to protect: it is settled with no claim.
   *
   * IDEMPOTENT FROM THE ROW: an answer already `pending_cash` is answered as the switch made, with
   * no call anywhere; one already paid online is answered `alreadyPaid`. Every refusal a guest
   * ceiling or an archived association would give is judged BEFORE the irreversible cancel at Lydia,
   * and again under the lock.
   */
  async switchToCash(caller: CashSwitchCaller): Promise<CashSwitchOutcome> {
    const guest = caller.kind === 'guest';
    const row = await this.cashSwitchRow(caller);
    const submissionId = row.id;
    this.logger.debug(
      `[Forms] switchToCash ${submissionId} by ${guest ? 'a guest receipt' : caller.userId.slice(0, 8)} (${row.paymentStatus})`
    );
    if (row.paymentStatus === 'pending_cash') {
      this.logger.log(`[Forms] switchToCash ${submissionId}: already waiting for cash - replay`);
      return { submissionId, cashPayment: true, cashExpiresAt: row.cashExpiresAt ?? null };
    }
    if (paidOnline(row)) {
      // A second press after a switch that found the request paid, or any answer paid online:
      // answered as that switch answered, never as "nothing to switch".
      this.logger.log(`[Forms] switchToCash ${submissionId}: already paid online - replay`);
      return { submissionId, alreadyPaid: true };
    }
    const form = await this.formRepo.findOne({ where: respondentFormWhere(row.formId) });
    // A guest reaching a form that is not public is told it does not exist, as `submit` does.
    if (!form || (guest && !form.isPublic))
      throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!guest) await this.assertRespondentReach(form, caller.userId);
    assertFormOpen(form);
    // An anonymous form refuses any charge at submit, so none of its answers has a card payment
    // to switch; one reaching here is answered as having nothing to switch, never moved.
    if (form.anonymous) throw this.cashSwitchRefused(submissionId, 'anonymous form');
    if (!acceptsCash(form) || (guest && form.cashPaymentExpiryDays == null)) {
      this.logger.log(
        `[Forms] switchToCash ${submissionId} refused on ${formTag(form)}: cash not offered` +
          (guest ? ' (a guest needs a cash deadline)' : '')
      );
      throw new ConflictException({
        statusCode: 409,
        code: FORM_CASH_NOT_OFFERED,
        message: 'This form does not take payment in person.',
      });
    }

    // Whether the request the row names can be settled: its Business and order_ref are never read
    // by default.
    const business = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: { id: true, lydiaVendorToken: true, lydiaOrderRef: true },
    });
    const settleable = oldRequestSettleable(
      {
        ...row,
        lydiaVendorToken: business?.lydiaVendorToken ?? null,
        lydiaOrderRef: business?.lydiaOrderRef ?? null,
      },
      !!form.associationId
    );
    if (cashSwitchRowRefusal(row, settleable)) {
      throw this.cashSwitchRefused(submissionId, `${row.paymentStatus} (settleable=${settleable})`);
    }
    // A row naming NO request but holding an order_ref (a failed or crashed issue, `intend`) may have
    // a payable request at Lydia: READ it before anything moves - found paid it is recorded and the
    // answer is "already paid"; still open or unreadable, the switch is refused. Never a switch to
    // cash over a request that may be paid (a lost callback would then charge twice).
    if (!row.paymentRequestId && !row.stripeSessionId && business?.lydiaOrderRef) {
      // A `pending` row still within its hold is a payment being issued right now: read for a
      // payment made, never reported as stuck.
      const withinHold =
        row.paymentStatus === 'pending' &&
        (await this.submissionRepo.count({
          where: livePendingWhere(form.id, { id: submissionId }),
        })) > 0;
      if (
        (await this.settleIssueUnknown(
          row,
          business.lydiaOrderRef,
          business.lydiaVendorToken ?? '',
          { withinHold, clearWhenFree: true }
        )) === 'paid'
      ) {
        return { submissionId, alreadyPaid: true };
      }
    }
    const userId = guest ? undefined : caller.userId;
    // One answer per person, before anything is cancelled at Lydia. Repeated under the lock.
    const oneAnswer = !!userId && !form.allowMultipleSubmissions;
    if (oneAnswer) {
      await this.assertNoOtherAnswer(this.submissionRepo.manager, form.id, userId!, submissionId);
    }
    // Who may answer, and at what price, judged NOW and before anything is cancelled at Lydia: a
    // switch sells only what a fresh cash submit would (the resume's own rule).
    await this.assertResumeQuote(form, row, userId, 'cash-switch');
    await this.assertGrantedTierIsARise(form, userId);
    // The archive and the guest ceiling, judged BEFORE the irreversible cancel at Lydia (a refusal
    // after it would leave the payer with neither payment), and again under the lock.
    await this.assertAssociationLiveUnderLock(this.submissionRepo.manager, form, 'cash switch');
    const visitorKey = guest
      ? (row.guestVisitorKey ?? guestVisitorKey(form.id, caller.visitorAddress))
      : null;
    if (visitorKey) {
      await this.assertGuestCeiling(this.submissionRepo.manager, form, submissionId, visitorKey);
    }

    // The option's places too, judged BEFORE the irreversible cancel at Lydia and again under the lock;
    // a row holding its seat already counts and is never refused by a quota lowered since. A refusal
    // yields to a payment the open request may already hold (`paidBeforeFullRefusal`).
    if (
      (await this.submissionRepo.count({
        where: seatHoldingWhere(form.id, { id: submissionId }),
      })) === 0
    ) {
      try {
        await assertRowReenters(
          this.submissionRepo.manager,
          form.id,
          form.items ?? [],
          row,
          'cash-switch'
        );
      } catch (refusal: unknown) {
        if (await this.paidBeforeFullRefusal(row, form, refusal)) {
          return { submissionId, alreadyPaid: true };
        }
      }
    }

    // The claim THIS press created, the only one its refusal may clear (an adopted one is another
    // press's, which may still be mid-call: clearing it would expose that press's seat).
    let claim: string | null = null;
    // What the finish's refusal means to the payer: whether the request was cancelled at Lydia by
    // this press, and whether the row still held its seat then (a FORM_FULL is then a hold that
    // lapsed DURING the call, not a released answer's plain refusal).
    let cancelledAtLydia = false;
    let heldAtClaim = false;
    try {
      if (row.paymentRequestId || row.stripeSessionId) {
        const claimed = await this.claimCashSwitch(row, form, settleable);
        if (claimed?.kind === 'replay') return claimed.outcome;
        heldAtClaim = claimed?.kind === 'claim';
        if (claimed?.created) claim = claimed.token;
        // NO LOCK HELD: the claim keeps the row's seat from every release while Lydia answers.
        const settled = await this.settleRequestAtProvider(row, form);
        cancelledAtLydia = true;
        if (settled === 'paid') {
          // `markPaid` clears the claim with the payment; this release covers a write that fails.
          if (claim) await this.releaseCashSwitchClaim(submissionId, claim, 'request paid');
          claim = null;
          this.logger.log(
            `[Forms] switchToCash ${submissionId}: the online request was paid - recorded, nothing switched`
          );
          try {
            await this.markPaid(
              submissionId,
              row.paymentRequestId ?? row.stripeSessionId ?? undefined
            );
          } catch (err: unknown) {
            // As `settleOpenRequest` answers it: the payment is Lydia's word, the write failed -
            // the next press, the callback or the reconciliation records it.
            throw this.previousPaymentOpen(
              submissionId,
              `recording the paid request failed: ${err instanceof Error ? err.message : String(err)}`
            );
          }
          return { submissionId, alreadyPaid: true };
        }
      }
      const done = await this.finishCashSwitch(row, form, settleable, {
        oneAnswer,
        userId,
        visitorKey,
      }).catch((err: unknown) => {
        throw cancelledAtLydia
          ? this.cashSwitchLostAfterCancel(submissionId, err, heldAtClaim)
          : err;
      });
      claim = null;
      return done;
    } catch (err: unknown) {
      // Every refusal clears the claim it CREATED: the row is the payer's again, as it was.
      if (claim) await this.releaseCashSwitchClaim(submissionId, claim, 'switch refused');
      throw err;
    }
  }

  /**
   * A finish refused AFTER the request was cancelled at Lydia (irreversible): the form filled up
   * once a hold that ran at the claim lapsed mid-call (`FORM_FULL`), or the form or its association closed mid-call
   * (404). Answered as what happened to the payer - the card request is gone, the cash answer could
   * not be kept, nothing was charged - instead of the bare refusal a fresh submit would read.
   * Any other refusal (one answer, the guest ceiling, a moved row) passes through unchanged.
   */
  private cashSwitchLostAfterCancel(
    submissionId: string,
    err: unknown,
    heldAtClaim: boolean
  ): unknown {
    const code =
      err instanceof BadRequestException
        ? (err.getResponse() as { code?: string } | string)
        : undefined;
    // A released answer's FORM_FULL is the plain refusal: it held no seat before the call either.
    const optionFull = typeof code === 'object' && code?.code === OPTION_FULL;
    const full =
      (heldAtClaim && typeof code === 'object' && code?.code === FORM_FULL) || optionFull;
    if (!full && !(err instanceof NotFoundException)) return err;
    this.logger.warn(
      `[Forms] switchToCash ${submissionId} refused after its request was cancelled at Lydia: ` +
        `${full ? 'the form or an option filled up after the hold lapsed' : 'the form or its association closed'} mid-call`
    );
    return new ConflictException({
      statusCode: 409,
      code: CASH_SWITCH_LOST_AFTER_CANCEL,
      message:
        'Your card payment was cancelled, but the cash payment could not be kept: the form or your option filled up, or the form closed, meanwhile. Nothing was charged.',
    });
  }

  /**
   * THE CLAIM of `switchToCash`, in one short row-locked transaction: a row still `pending` within
   * its hold (the only one whose seat a release would take) gets `cashSwitchClaimId`, a token of
   * this press. Answers the token and whether this press created it; null when the row holds no
   * seat to protect (released already, or past its hold - settled with no claim); or the replay
   * when the switch was made meanwhile.
   *
   * A row ALREADY claimed (another press still mid-call, or one a crash left) is ADOPTED, never
   * overwritten: this press re-drives it but owns no claim, so its refusal clears nothing - the
   * other press's seat stays kept until a finish (which clears whatever claim is there) or the
   * sweep at the end of the hold (review of #4019, D1).
   */
  private async claimCashSwitch(
    row: Submission,
    form: Form,
    settleable: boolean
  ): Promise<
    | { kind: 'claim'; token: string; created: boolean }
    | { kind: 'replay'; outcome: CashSwitchOutcome }
    | null
  > {
    const submissionId = row.id;
    return this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
      const locked = await manager.findOne(Submission, {
        where: { id: submissionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      const replay = this.switchReplayOrRefusal(row, locked, settleable);
      if (replay) return { kind: 'replay', outcome: replay };
      if (locked.cashSwitchClaimId && isRetryClaimToken(locked.cashSwitchClaimId)) {
        // A retry of the card answer is settling its request (`claimRetrySettle`): never adopted.
        throw this.previousPaymentOpen(
          submissionId,
          'a retry of this answer is settling its request'
        );
      }
      const holds =
        (await manager.count(Submission, {
          where: livePendingAtClockWhere(form.id, { id: submissionId }),
        })) > 0;
      if (!holds) {
        this.logger.debug(
          `[Forms] switchToCash ${submissionId}: ${locked.paymentStatus}, no seat held - settled with no claim`
        );
        return null;
      }
      if (locked.cashSwitchClaimId) {
        this.logger.log(
          `[Forms] switchToCash ${submissionId}: already claimed - adopted, re-driving it (its seat stays kept)`
        );
        return { kind: 'claim', token: locked.cashSwitchClaimId, created: false };
      }
      const token = crypto.randomUUID();
      await manager.update(Submission, submissionId, { cashSwitchClaimId: token });
      this.logger.log(
        `[Forms] switchToCash ${submissionId}: claimed - its seat is kept from every release while Lydia answers`
      );
      return { kind: 'claim', token, created: true };
    });
  }

  /**
   * THE CLAIM OF A RETRY (`submit` on a live pending row), in one short row-locked transaction: the
   * same durable `cashSwitchClaimId` a switch to cash uses, taken BEFORE the old request is cancelled
   * at Lydia (`settleOpenRequest`). Until the retry's transaction re-reads the row it still names the
   * cancelled request, so Lydia's cancel callback and a success page's poll (`confirmPayment`) both
   * read it dead and would release the row - and a single seat could go to another payer in between
   * (review of #2210). Every release path refuses a claimed row, so none can.
   *
   * Answers the token, or null when the row holds no seat to protect (past its hold: settled with no
   * claim, as before). A row ALREADY claimed (a switch to cash, or another retry mid-call) refuses
   * `PREVIOUS_PAYMENT_OPEN`: two presses never settle one answer twice. A claim a crash leaves ends
   * with the row's hold (`expireStalePendingPayments`).
   */
  private async claimRetrySettle(row: Submission, form: Form): Promise<string | null> {
    this.logger.debug(
      `[Forms] submit retry ${row.id}: claiming the row before its request is settled`
    );
    return this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
      const locked = await manager.findOne(Submission, {
        where: { id: row.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !locked ||
        locked.paymentStatus !== 'pending' ||
        locked.paymentRequestId !== row.paymentRequestId ||
        locked.stripeSessionId !== row.stripeSessionId
      ) {
        throw this.previousPaymentOpen(row.id, 'the row changed before its request was settled');
      }
      if (locked.cashSwitchClaimId) {
        throw this.previousPaymentOpen(
          row.id,
          'another switch or retry of this answer is settling its request'
        );
      }
      const holds =
        (await manager.count(Submission, {
          where: livePendingAtClockWhere(form.id, { id: row.id }),
        })) > 0;
      if (!holds) {
        this.logger.debug(`[Forms] submit retry ${row.id}: no seat held - settled with no claim`);
        return null;
      }
      const token = newRetryClaimToken();
      await manager.update(Submission, row.id, { cashSwitchClaimId: token });
      this.logger.log(
        `[Forms] submit retry ${row.id}: claimed - its seat is kept from every release while Lydia answers`
      );
      return token;
    });
  }

  /**
   * Clears THIS press's claim (`claimCashSwitch`), conditionally on its token: a later press that
   * re-drove the row owns the claim now. A failure is accused: the claim then ends with the row's
   * hold (`expireStalePendingPayments`), the release paths refusing the row until then.
   */
  private async releaseCashSwitchClaim(
    submissionId: string,
    token: string,
    why: string,
    by = 'switchToCash'
  ): Promise<void> {
    try {
      const cleared = await this.submissionRepo.update(
        { id: submissionId, cashSwitchClaimId: token },
        { cashSwitchClaimId: null }
      );
      this.logger.log(
        `[Forms] ${by} ${submissionId}: claim ${cleared?.affected === 0 ? 'already taken over' : 'cleared'} (${why})`
      );
    } catch (err: unknown) {
      this.logger.error(
        `[Forms] ${by} ${submissionId}: clearing the claim failed (${why}): ${err instanceof Error ? err.message : String(err)} - it ends with the row's hold`
      );
    }
  }

  /**
   * THE FINISH of `switchToCash`, one short transaction in the one lock order (association, form,
   * row), with nothing external inside: the row as read (`switchReplayOrRefusal`), one answer per
   * person, then the seat - KEPT when the hold still runs at the wall clock (the claim kept every
   * release away, and every count already includes it), else re-taken with the capacity check a
   * fresh submit makes (`FORM_FULL`) - and the guest ceiling counted as a direct guest cash answer
   * is, under the form lock (a row whose visitor key was forgotten is written the presser's).
   *
   * THE WAITING LIST GOES FIRST (`waitlist.ts`), as in `submit` and `resumePayment`: a row re-taking
   * a seat promotes the first in line into every free place BEFORE it counts one, so a released
   * answer switched to cash never overtakes the people waiting. On a form that is then full, the
   * switch answers `FORM_FULL` - with a list, the person joins it by the ordinary submit path
   * (reversible default, `docs/wiki/forms.md`). A refusal rolls the promotion back with it, so the
   * places are promoted again on their own; those promoted are told after the commit.
   */
  private async finishCashSwitch(
    row: Submission,
    form: Form,
    settleable: boolean,
    who: { oneAnswer: boolean; userId: string | undefined; visitorKey: string | null }
  ): Promise<CashSwitchOutcome> {
    const submissionId = row.id;
    let promotedHere: PromotedAnswer[] = [];
    let outcome: CashSwitchOutcome;
    try {
      outcome = await this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
        await this.assertAssociationLiveUnderLock(manager, form, 'cash switch');
        await lockFormSeats(manager, form.id);
        const locked = await manager.findOne(Submission, {
          where: { id: submissionId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
        const replay = this.switchReplayOrRefusal(row, locked, settleable);
        if (replay) return replay;
        if (who.oneAnswer) {
          await this.assertNoOtherAnswer(manager, form.id, who.userId!, submissionId);
        }
        // The hold judged at THIS instant: the transaction began after a call of unknown length.
        const holdsSeat =
          (await manager.count(Submission, {
            where: livePendingAtClockWhere(form.id, { id: submissionId }),
          })) > 0;
        if (!holdsSeat && form.maxSubmissions) {
          // The first in line takes every free place BEFORE this answer counts one.
          promotedHere = await promoteFromWaitlist(
            manager,
            form.id,
            'cash-switch',
            this.logger,
            this.onlineCollects
          );
          // The capacity, as a fresh submit counts it: this row holds no seat, so it needs one free.
          const count = await countSeatsTaken(manager, form.id, who.userId);
          if (!seatsFit(count, Number(locked.seats), form.maxSubmissions)) {
            this.logger.log(
              `[Forms] switchToCash ${submissionId} refused: ${formTag(form)} is full (${count}/${form.maxSubmissions})`
            );
            throw formRefusal(FORM_FULL, 'Form is full');
          }
        }
        // A lapsed seat re-taken re-enters the count of an option's places, capped form or not.
        if (!holdsSeat) {
          await assertRowReenters(manager, form.id, form.items ?? [], locked, 'cash-switch');
        }
        if (who.visitorKey) {
          await this.assertGuestCeiling(
            manager,
            form,
            submissionId,
            locked.guestVisitorKey ?? who.visitorKey
          );
        }
        return this.writeCashSwitch(
          manager,
          locked,
          form,
          who.visitorKey,
          holdsSeat ? 'seat kept' : 'seat re-taken'
        );
      });
    } catch (e: unknown) {
      // A refusal after the promotion rolled it back: the places are promoted again on their own.
      // NOT A SILENT SWALLOW: `promoteWaitlist` logs every failure at ERROR before it throws, so
      // this catch only keeps the refusal `e` as what this caller is answered.
      if (promotedHere.length > 0) {
        await this.promoteWaitlist(form.id, 'cash-switch').catch(() => undefined);
      }
      throw e;
    }
    await this.tellPromoted(promotedHere);
    return outcome;
  }

  /**
   * Under a lock of `switchToCash`: the row as it is NOW against the row as it was read. Answers the
   * replay when the switch was made meanwhile; throws when the row moved in a way the switch must
   * not follow; null when it may proceed. A row may only have been RELEASED since (our own cancel's
   * callback, the expiry job) - never moved INTO `pending` by a resume or a submit's retry, which is
   * about to hand it to Lydia. Two checks catch every such move, because each one CLEARS the ids:
   * a row read naming a request now names another (or none), and a row read naming none is now
   * `pending` naming none (`assertNotBeingIssued`) - or names the new request, which differs.
   */
  private switchReplayOrRefusal(
    read: Submission,
    locked: Submission,
    settleable: boolean
  ): CashSwitchOutcome | null {
    const submissionId = locked.id;
    // Two simultaneous presses: the second queues on the lock and finds the switch made.
    if (locked.paymentStatus === 'pending_cash') {
      this.logger.log(`[Forms] switchToCash ${submissionId}: switched meanwhile - replay`);
      return { submissionId, cashPayment: true, cashExpiresAt: locked.cashExpiresAt ?? null };
    }
    if (
      locked.paymentRequestId !== read.paymentRequestId ||
      locked.stripeSessionId !== read.stripeSessionId
    ) {
      this.logger.log(
        `[Forms] switchToCash ${submissionId} refused: ${read.paymentStatus} -> ${locked.paymentStatus} since the read ` +
          `(request ${read.paymentRequestId ?? 'none'} -> ${locked.paymentRequestId ?? 'none'}): another payment of this answer is in progress`
      );
      throw new ConflictException({
        statusCode: 409,
        code: PAYMENT_IN_PROGRESS,
        message: 'A payment of this answer is already in progress.',
      });
    }
    this.assertNotBeingIssued(locked);
    // A payment, or a manager's decision, since the read: not switchable.
    if (cashSwitchRowRefusal(locked, settleable)) {
      throw this.cashSwitchRefused(submissionId, `${locked.paymentStatus} under the lock`);
    }
    return null;
  }

  /**
   * A `pending` row naming NO request is one a submit or a resume is issuing right now
   * (`issueOnlineRequest` names it once Lydia answers): the request about to exist is the one to
   * pay, and switching under it would leave a payable request on a cash answer.
   */
  private assertNotBeingIssued(row: Submission): void {
    if (row.paymentStatus !== 'pending' || row.paymentRequestId || row.stripeSessionId) return;
    this.logger.log(
      `[Forms] switchToCash ${row.id} refused: pending and naming no request - being issued`
    );
    throw new ConflictException({
      statusCode: 409,
      code: PAYMENT_IN_PROGRESS,
      message: 'A payment of this answer is already in progress.',
    });
  }

  /**
   * PP5 for a switch, as a direct guest cash answer is counted: the visitor's OTHER waiting answers
   * (`guest-visitor.ts`). A row still waiting under that key is already among them, so for it the
   * count cannot change; a released row adds one.
   */
  private async assertGuestCeiling(
    manager: EntityManager,
    form: Form,
    submissionId: string,
    visitorKey: string
  ): Promise<void> {
    const waiting = (
      await manager.find(Submission, {
        where: [
          livePendingWhere(form.id, { guestVisitorKey: visitorKey }),
          { formId: form.id, guestVisitorKey: visitorKey, paymentStatus: 'pending_cash' },
        ],
      })
    ).filter((other) => other.id !== submissionId).length;
    if (waiting < GUEST_PENDING_CEILING) return;
    this.logger.warn(
      `[Forms] switchToCash ${submissionId} refused on ${formTag(form)}: this visitor already ` +
        `has ${waiting} other answers waiting for payment (ceiling ${GUEST_PENDING_CEILING})`
    );
    throw new HttpException(
      {
        statusCode: 429,
        code: GUEST_PENDING_LIMIT,
        message: `This visitor already has ${GUEST_PENDING_CEILING} answers waiting for payment on this form. Pay or let one expire first.`,
      },
      HttpStatus.TOO_MANY_REQUESTS
    );
  }

  /**
   * The switch's one write, under the caller's locks: the deadline and its one notice exactly as a
   * direct cash answer is written (`submit`), by named columns. The request ids stay - the trace a
   * late confirmation is matched against. A guest's visitor key is the row's own while it still has
   * one (the visitor who answered stays the one counted), else the switching visitor's.
   */
  private async writeCashSwitch(
    manager: EntityManager,
    locked: Submission,
    form: Form,
    visitorKey: string | null,
    seat: 'seat kept' | 'seat re-taken'
  ): Promise<CashSwitchOutcome> {
    const now = new Date();
    const cashExpiresAt =
      form.cashPaymentExpiryDays != null
        ? new Date(now.getTime() + form.cashPaymentExpiryDays * 24 * 60 * 60 * 1000)
        : null;
    const cashReminderDue =
      cashExpiresAt && locked.userId ? cashReminderDueAt(cashExpiresAt, now) : null;
    const key = visitorKey ? (locked.guestVisitorKey ?? visitorKey) : null;
    await manager.update(Submission, locked.id, {
      paymentStatus: 'pending_cash',
      paymentMethod: 'cash',
      paymentCancelOrigin: null,
      cashExpiresAt,
      cashReminderDueAt: cashReminderDue,
      cashReminderNotifiedAt: null,
      // The switch is done: its claim, if any (`claimCashSwitch`), ends with it.
      cashSwitchClaimId: null,
      ...(key ? { guestVisitorKey: key } : {}),
    });
    this.logger.log(
      `[Forms] switchToCash ${locked.id}: ${locked.paymentStatus} -> pending_cash ` +
        `(${seat}, until ${cashExpiresAt?.toISOString() ?? 'no deadline'})`
    );
    return { submissionId: locked.id, cashPayment: true, cashExpiresAt };
  }

  /**
   * The row a switch is about: the member's OWN answer (another person's, or a guest's, answers as
   * missing), or the one a guest's receipt proves (`GUEST_RECEIPT_NOT_FOUND` otherwise, nothing of
   * the receipt logged - it is the credential).
   */
  private async cashSwitchRow(caller: CashSwitchCaller): Promise<Submission> {
    if (caller.kind === 'member') {
      const row = await this.submissionRepo.findOne({ where: { id: caller.submissionId } });
      if (!row || !row.userId || row.userId !== caller.userId) {
        throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      }
      return row;
    }
    const row = isGuestReceiptShape(caller.receipt)
      ? await this.submissionRepo.findOne({
          where: { guestReceiptHash: hashGuestReceipt(caller.receipt) },
        })
      : null;
    if (!row || row.userId) {
      this.logger.warn('[Forms] cash switch refused: the receipt matches no guest answer');
      throw new NotFoundException(
        formAreaRefusal('FORM_GUEST_RECEIPT_NOT_FOUND', GUEST_RECEIPT_NOT_FOUND)
      );
    }
    return row;
  }

  /** The typed 409 of a switch refused from the row or the form, logged at INFO with why. */
  private cashSwitchRefused(submissionId: string, why: string): ConflictException {
    this.logger.log(
      `[Forms] switchToCash ${submissionId} refused: ${why} -> ${PAYMENT_NOT_SWITCHABLE}`
    );
    return new ConflictException({
      statusCode: 409,
      code: PAYMENT_NOT_SWITCHABLE,
      message: 'This answer has no online payment to settle in person.',
    });
  }

  /**
   * THE GUEST RECEIPT PAGE'S "PAYER EN DIRECT": the switch for the answer the receipt proves, then
   * the receipt's own view of it (`GuestReceiptView`, the allowlist) - read from the row, never asked
   * of Lydia again: the switch settled the request itself.
   */
  async switchGuestToCash(receipt: unknown, visitorAddress: string): Promise<GuestReceiptView> {
    const { submissionId } = await this.switchToCash({ kind: 'guest', receipt, visitorAddress });
    const current = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!current)
      throw new NotFoundException(
        formAreaRefusal('FORM_GUEST_RECEIPT_NOT_FOUND', GUEST_RECEIPT_NOT_FOUND)
      );
    const view = toGuestReceiptView(await this.submitterAnswer(current));
    this.logger.log(
      `[Forms] guest cash switch: submission ${submissionId} is ${view.paymentStatus}`
    );
    return view;
  }

  /**
   * Whether the DATABASE clock is still before `instant`: the one reading of "has the early-bird
   * ended" (`seats-and-early-bird.ts`), taken from the database like every hold, never the service's.
   */
  private async beforeInstant(instant: Date | string): Promise<boolean> {
    const [row] = (await this.submissionRepo.manager.query(
      `SELECT now() < $1::timestamptz AS before`,
      [instant instanceof Date ? instant.toISOString() : instant]
    )) as { before: boolean }[];
    this.logger.debug(`[FORMS] early-bird instant ${String(instant)}: before=${row.before}`);
    return row.before === true;
  }

  /**
   * THE PRICE OF ONE ANSWER, by the submit's own rules: the whole quote once per cursus, the
   * cheapest wins (D32), then every visible question's supplement and every priced grid's lines,
   * computed here from the form and the person's facts - never from a client amount. Shared by
   * `submit` and `resumePayment` (which re-quotes the stored answer, so a resume never sells what a
   * fresh submit would refuse). Refuses as a submit does: an unavailable cell
   * (`FORM_COMBINATION_UNAVAILABLE`), a required question left empty, a total above the payable
   * maximum. `storedAnswers` receives each grid's answer as judged. `path` names the caller in
   * every log line, so a re-quote from `check` or a resume never reads as a submit.
   */
  private priceAnswer(
    form: Form,
    facts: PricingFacts,
    visible: Set<string>,
    visibleAnswers: Record<string, string[]>,
    answers: Record<string, any>,
    storedAnswers: Record<string, any>,
    path: PricingPath
  ): { totalCents: number; lines: ProductGridLine[] | null } {
    const pricedQuestions = pricedQuestionIds(form.priceMatrix);
    // The WHOLE price, once per cursus, and the cheapest wins (D32): the base cell and every grid's
    // lines below are read from that ONE cursus, so what is stored is what was charged.
    const quote = quoteSubmission(form, { ...facts, answers: visibleAnswers }, visible, answers);
    const { baseCents } = quote.quote;
    this.logger.debug(
      `[FORMS] ${path} ${formTag(form)} priced on ${describeCursus(quote)} ` +
        `total=${quote.cents ?? 'unavailable'}`
    );
    // The cell the manager marked as not existing. A refusal, not a price of zero - and refused
    // here rather than in `assertMaySubmit` because only the visible answers decide the cell.
    if (baseCents === null) {
      this.logger.debug(`[FORMS] ${path} refused by an unavailable grid cell ${formTag(form)}`);
      throw new ForbiddenException({
        statusCode: 403,
        code: FORM_COMBINATION_UNAVAILABLE,
        message: 'This combination is not available on this form.',
      });
    }

    // Validation & Price Calculation
    let totalCents = baseCents;
    const lineItems: any[] = [];
    const currency = form.currency.toLowerCase();

    if (baseCents > 0) {
      lineItems.push({
        price_data: {
          currency,
          product_data: { name: `${form.title} (Registration)` },
          unit_amount: baseCents,
        },
        quantity: 1,
      });
    }

    // The priced grids' lines, computed HERE from the stored grid and this person's category - never
    // from an amount a client sent - and snapshotted on the row (`submissions.lines`, migration 137).
    const gridLines: ProductGridLine[] = [];
    for (const item of form.items) {
      // A question this submitter never saw neither charges them nor blocks them.
      if (!visible.has(item.id)) continue;
      const answer = answers[item.id];
      // A priced grid is judged by its own rule (declared cells, 0..maxPerCell, no closed cell) with
      // a CODED refusal - an app that cannot draw it sends a non-object and is told to update
      // (`PRODUCT_GRID_ANSWER_MISSING`). An untouched grid (no answer, `{}`) is accepted and stores
      // nothing; what is stored otherwise is the answer as judged: the ordered cells only. A grid
      // switched "Obligatoire" demands ONE unit of its own, refused like any required question
      // (owner, 2026-11-13: no rule over the whole order).
      if (isProductGridItem(item)) {
        const priced = priceProductGridAnswer(item, answer, quote.view);
        if (item.required && !productGridOrdered(priced.answer)) {
          this.logger.debug(
            `[FORMS] ${path} refused: required grid ${item.id} holds no unit ${formTag(form)}`
          );
          throw formRefusal(FORM_ANSWER_MISSING, `Missing required field: ${item.label}`, item.id);
        }
        if (priced.units > 0) storedAnswers[item.id] = priced.answer;
        else delete storedAnswers[item.id];
        gridLines.push(...priced.lines);
        continue;
      }
      if (item.required && !isQuestionAnswered(item, answer)) {
        throw formRefusal(FORM_ANSWER_MISSING, `Missing required field: ${item.label}`, item.id);
      }

      // A question the grid prices on has already been paid for by the cell it selected. Adding its
      // modifier on top would charge the same choice twice, silently, in the direction that
      // overcharges - so it is skipped here rather than trusted to be zero in the document.
      if (
        answer &&
        isChoiceQuestion(item) &&
        item.options?.length &&
        !pricedQuestions.has(item.id)
      ) {
        totalCents = this.calculateModifiers(item, answer, totalCents, lineItems, currency);
      }
    }
    const lines = gridLines.length > 0 ? gridLines : null;
    if (lines) {
      const gridCents = productGridTotalCents(lines);
      totalCents += gridCents;
      this.logger.debug(
        `[FORMS] ${path} ${formTag(form)}: ${lines.length} grid line(s), ` +
          `${gridCents} cents, total ${totalCents} cents`
      );
      // Refused BEFORE any row is written, whichever the payment method: a total above what one
      // payment may carry is no order anybody can pay, and a row must never hold it.
      if (totalCents > PROVIDER_MAX_AMOUNT_CENTS) {
        this.logger.warn(
          `[FORMS] ${path}: grid order refused: total=${totalCents} cents above ${PROVIDER_MAX_AMOUNT_CENTS} ` +
            `${formTag(form)}`
        );
        throw amountOutOfRange(
          PROVIDER_MIN_AMOUNT_CENTS,
          PROVIDER_MAX_AMOUNT_CENTS,
          `Total amount (${(totalCents / 100).toFixed(2)} ${currency.toUpperCase()}) is above the ` +
            `payable maximum ${(PROVIDER_MAX_AMOUNT_CENTS / 100).toFixed(2)} ${currency.toUpperCase()}.`
        );
      }
    }
    return { totalCents, lines };
  }

  /** The typed 409 of a resume refused from the row, logged at INFO (a second tab is expected). */
  private resumeRefused(
    submissionId: string,
    status: string,
    code: ResumeRowRefusal
  ): ConflictException {
    this.logger.log(`[Forms] resumePayment ${submissionId} refused: ${status} -> ${code}`);
    return new ConflictException({
      statusCode: 409,
      code,
      message:
        code === PAYMENT_IN_PROGRESS
          ? 'A payment of this answer is already in progress.'
          : 'This answer has no payment to resume.',
    });
  }

  /**
   * ISSUES THE ONE LYDIA REQUEST A `pending` ANSWER WAITS ON, and stores both of its ids on the row.
   *
   * Shared by `submit` (a new answer, or a retry reusing a live row) and `resumePayment` (a
   * released answer paid again): the row is already `pending` and names NO request when this runs,
   * which is what makes a concurrent caller refuse instead of issuing a second one. Anything that
   * fails before Lydia answers releases the row (`releaseUnissuedRow`): nothing is payable, so it
   * holds no seat. The amount is the caller's, computed server-side and never from the client.
   */
  private async issueOnlineRequest(
    form: Form,
    submissionId: string,
    totalCents: number,
    opts: {
      /** Which path issues it: what a request withheld from a moved row answers is worded for it. */
      issuedFor: 'submit' | 'resume' | 'balance';
      /**
       * Which payment of an answer paid in two times this request carries (`form-instalments.ts`):
       * named to the payer at Lydia, and the BALANCE is issued on a `paid_deposit` row, never a `pending` one.
       */
      part?: 'deposit' | 'balance';
      guest: boolean;
      /** The guest's receipt, minted by `submit` for a guest paying online; null for a member. */
      receiptToken: string | null;
      userId: string | undefined;
      payerEmail: string | undefined;
      successUrl: string | undefined;
      cancelUrl: string | undefined;
    }
  ): Promise<SubmitOutcome> {
    const currency = form.currency.toLowerCase();
    // Delegate checkout creation to the central payment service as a single consolidated item
    const singleLineItem: any[] = [
      {
        price_data: {
          currency,
          product_data: {
            name: `${form.title} (${opts.part === 'deposit' ? 'Deposit' : opts.part === 'balance' ? 'Balance' : 'Registration'})`,
          },
          unit_amount: totalCents,
        },
        quantity: 1,
      },
    ];

    const checkoutUrl = coreUrl('payments/create-checkout-session');

    // Out of the try: a refusal naming the Business (Lydia's error 5 / 2701) reverts the
    // readiness of the HOLDER of the vendor token the request was sent to.
    let connectAccountId: string | undefined;
    // Whether that revert already ran (the bridge's re-issue below runs it itself).
    let reverted = false;
    // Whether an issuing call was SENT: a failure after it may have left a request at Lydia.
    let sent = false;
    // The status the row holds while this request is issued: `pending` for an answer's first (or only)
    // payment, `paid_deposit` for the BALANCE of one paid in two times (its seat is held already).
    const issuingOn = opts.part === 'balance' ? 'paid_deposit' : 'pending';
    try {
      // If the form belongs to an association, route payment via its connected account
      if (form.associationId) {
        await this.associationsService.assertPaymentsReady(form.associationId);
        const acctId = await this.associationsService.getPaymentAccountId(form.associationId);
        if (acctId) connectAccountId = acctId;
      }

      // order_ref for Lydia's request/do callback (see webhook.controller.ts).
      const activeProvider = await this.associationsService.getActivePaymentProvider();
      if (activeProvider === 'disabled') {
        this.logger.warn(`[Forms] Paid submission ${submissionId} refused: payments are disabled`);
        throw new BadRequestException(
          formAreaRefusal('FORM_PAYMENTS_DISABLED', PAYMENTS_DISABLED_MESSAGE)
        );
      }
      // The provider's payable range, refused here rather than by core: the SAME typed answer
      // (code + bounds) the payer's page words in their language, one call sooner. AFTER the
      // disabled check, so a form on an estate with payments off says that, not a range. The
      // catch below releases the row and passes this exception through untouched.
      if (totalCents < PROVIDER_MIN_AMOUNT_CENTS || totalCents > PROVIDER_MAX_AMOUNT_CENTS) {
        this.logger.warn(
          `[Forms] Paid submission ${submissionId} refused: total=${totalCents} cents outside ` +
            `${PROVIDER_MIN_AMOUNT_CENTS}-${PROVIDER_MAX_AMOUNT_CENTS} ${formTag(form)}`
        );
        throw amountOutOfRange(
          PROVIDER_MIN_AMOUNT_CENTS,
          PROVIDER_MAX_AMOUNT_CENTS,
          `Total amount (${(totalCents / 100).toFixed(2)} ${currency.toUpperCase()}) is outside the ` +
            `payable range ${(PROVIDER_MIN_AMOUNT_CENTS / 100).toFixed(2)}-` +
            `${(PROVIDER_MAX_AMOUNT_CENTS / 100).toFixed(2)} ${currency.toUpperCase()}. Adjust the form price.`
        );
      }

      const frontendUrl = this.configService.get('FRONTEND_URL') || 'http://localhost';
      // A guest is sent back to the public form's RECEIPT page, never to `/forms/success`: that
      // page reads the answer through a session the guest has not got. The URL carries the
      // receipt and nothing that decides anything: the page only asks the server, which asks
      // Lydia. The server chooses it; a guest names no return URL (`GuestSubmitFormDto`).
      // `receipt` is minted for exactly this case (a guest paying online), above the transaction.
      const guestReturn = opts.guest
        ? `${frontendUrl}/f/${encodeURIComponent(form.id)}/receipt?receipt=${opts.receiptToken}`
        : null;
      const successUrl = guestReturn
        ? guestReturn
        : resolveCheckoutCallbackUrl(
            opts.successUrl,
            `${frontendUrl}/forms/success?session_id={CHECKOUT_SESSION_ID}`,
            frontendUrl
          );
      const cancelUrl = guestReturn
        ? guestReturn
        : resolveCheckoutCallbackUrl(
            opts.cancelUrl,
            `${frontendUrl}/forms/cancel?session_id={CHECKOUT_SESSION_ID}`,
            frontendUrl
          );
      // One order_ref PER REQUEST: Lydia refuses one it has seen, and a retry reuses this row.
      let idempotencyKey = formOrderRef(submissionId);
      const issueOn = (account: string | undefined, orderRef: string) =>
        axios.post(
          checkoutUrl,
          {
            lineItems: singleLineItem,
            successUrl: withSubmissionReturnKey(successUrl, submissionId),
            cancelUrl: withSubmissionReturnKey(cancelUrl, submissionId),
            metadata: {
              submissionId: submissionId,
              formId: form.id,
              userId: opts.userId ?? '',
            },
            connectAccountId: account,
            idempotencyKey: orderRef,
            payerEmail: opts.payerEmail,
            // The request dies before the seat is released (`seat-hold.ts`).
            expireAfterSeconds: PAYMENT_REQUEST_LIFETIME_SECONDS,
          },
          internalCoreRequestConfig()
        );
      // THE ORDER_REF AND THE BUSINESS ARE WRITTEN BEFORE THE CALL, durably: a call that fails after
      // it was sent (`issue-unknown`) may have left a payable request the row does not name, and
      // only this pair finds it again at Lydia (`settleIssueUnknown`). Conditional on the row still
      // being the one this issue was opened for; a write that matches nothing is a path that moved
      // the row, which the named write below then refuses as it always has.
      const intend = async (orderRef: string, account: string | undefined) => {
        // No Business, no read: a form with no account to collect on records nothing, and an
        // unknown outcome on it stays fail-closed (`oldRequestSettleable`).
        if (!account) return;
        const written = await this.submissionRepo.update(
          {
            id: submissionId,
            paymentStatus: issuingOn,
            paymentRequestId: IsNull(),
            stripeSessionId: IsNull(),
          },
          { lydiaOrderRef: orderRef, lydiaVendorToken: account }
        );
        if (written?.affected === 0) {
          // The row is no longer the one this issue was opened for: nothing is SENT, since a request
          // that no stored order_ref names could never be found again.
          this.logger.warn(
            `[Forms] submission ${submissionId}: moved before its order_ref ${orderRef} could be recorded - ` +
              `NO request sent (a request the row does not name could never be read back)`
          );
          throw this.issueWithdrawn(opts.issuedFor);
        }
        this.logger.debug(
          `[Forms] submission ${submissionId}: order_ref ${orderRef} recorded before the call`
        );
      };
      let res;
      try {
        await intend(idempotencyKey, connectAccountId);
        sent = true;
        res = await issueOn(connectAccountId, idempotencyKey);
      } catch (err: unknown) {
        const cause = lydiaReadinessRefusal(err);
        if (!cause || !connectAccountId || !form.associationId) throw err;
        reverted = true;
        const reissue = await this.associationsService.revertLydiaReadinessAfterRefusal(
          connectAccountId,
          cause,
          { path: opts.guest ? 'form-guest' : 'form', id: submissionId },
          lydiaRefusalDetail(err)
        );
        if (!reissue) throw err;
        // A bridge's switch back (owner, 2026-11-13): error 5 on the Business a switch made
        // active, answered before any request existed. The SAME answer is issued ONCE on the
        // account that collects now - re-resolved and re-checked, with a new order_ref - and a
        // refusal of that one is the ordinary revert below. NOT a fallback: logged and counted.
        await this.associationsService.assertPaymentsReady(form.associationId);
        const historical = await this.associationsService.getPaymentAccountId(form.associationId);
        if (!historical || historical === connectAccountId) throw err;
        this.logger.warn(
          `${LYDIA_BRIDGE_LOG_TAG} submission ${submissionId}: error 5 on the Business a ` +
            `bridge switch made active, switched back - the SAME payment is re-issued once on ` +
            `the historical account (nothing was issued on the first)`
        );
        connectAccountId = historical;
        idempotencyKey = formOrderRef(submissionId);
        reverted = false;
        await intend(idempotencyKey, connectAccountId);
        res = await issueOn(connectAccountId, idempotencyKey);
      }

      const data = res.data || {};
      const sessionUrl = data.url || data.checkoutUrl || null;
      const sessionId = data.id || data.sessionId || null;
      const requestId: string | null = typeof data.requestId === 'string' ? data.requestId : null;

      if (!sessionUrl) {
        // Core answered, but with no URL: whether Lydia created a request is not known.
        await this.releaseUnissued(submissionId, opts.part, 'issue-unknown');
        return {
          message: data.message || 'Payment service did not return a checkout URL',
          submissionId: submissionId,
        };
      }

      if (sessionId || requestId) {
        // Named columns: a whole-entity save would write back a stale `paymentRequestedAt`.
        // The order_ref and the Business beside the ids: what a refund of this payment is sent
        // with (migration 120) - the order_ref's attempt part is random and kept nowhere else.
        // OVERWRITTEN by each new request, and the LAST one is the only one that can be paid: a
        // retry first settles the request before it at Lydia (D2, `settleOpenRequest`) - cancelled,
        // or found paid and no new request issued - and refuses while it cannot. So no answer ever
        // holds two payable requests, and the order_ref kept is the one the money came through.
        //
        // CONDITIONAL on the row still being the one this issue was opened for - `pending`, naming
        // no request: a path that moved it meanwhile (a switch to cash, `switchToCash`, refuses such
        // a row, so this is expected never) must not get a payable request written onto it.
        const named = await this.submissionRepo.update(
          {
            id: submissionId,
            paymentStatus: issuingOn,
            paymentRequestId: IsNull(),
            stripeSessionId: IsNull(),
          },
          {
            stripeSessionId: sessionId,
            paymentRequestId: requestId,
            lydiaOrderRef: idempotencyKey,
            lydiaVendorToken: connectAccountId ?? null,
          }
        );
        if (named?.affected === 0) {
          await this.withdrawOrphanRequest(submissionId, {
            requestId,
            sessionId,
            orderRef: idempotencyKey,
            connectAccountId: connectAccountId ?? null,
          });
          throw this.issueWithdrawn(opts.issuedFor);
        }
      }

      // Lydia issued a request on this Business: the proof a bridge switch waits for before
      // telling its managers "active" (lydia-account-bridge.ts). A no-op for any other Business.
      if (connectAccountId) {
        await this.associationsService.noteLydiaRequestIssued(connectAccountId);
      }
      return { checkoutUrl: sessionUrl, submissionId: submissionId };
    } catch (err: unknown) {
      // No request is NAMED, so the row stops holding a seat. Refused before anything was sent, or
      // answered with a TYPED refusal (`coreRefusedRequest`), nothing exists at Lydia; any other
      // failure after the call was sent (a timeout, a 5xx, an untyped 4xx) leaves its outcome
      // unknown, recorded so a resume is not offered.
      await this.releaseUnissued(
        submissionId,
        opts.part,
        sent && !coreRefusedRequest(err) ? 'issue-unknown' : 'unissued'
      );
      const cause = lydiaReadinessRefusal(err);
      if (cause && connectAccountId && !reverted) {
        await this.associationsService.revertLydiaReadinessAfterRefusal(
          connectAccountId,
          cause,
          { path: opts.guest ? 'form-guest' : 'form', id: submissionId },
          lydiaRefusalDetail(err)
        );
      }
      throw mapCorePaymentError(err, this.logger, 'Forms');
    }
  }

  /**
   * The 409 of an issue whose row moved under it, worded for the path that issued it: a resume's
   * answer is no longer resumable, a fresh submit's answer changed under it (nothing was charged,
   * the form is to be reloaded).
   */
  private issueWithdrawn(issuedFor: string | undefined): ConflictException {
    this.logger.log(
      `[Forms] a ${issuedFor ?? 'unknown'} payment request was withdrawn: its row moved`
    );
    return new ConflictException(
      issuedFor !== 'submit'
        ? {
            statusCode: 409,
            code: PAYMENT_NOT_RESUMABLE,
            message: 'This answer is no longer waiting for an online payment.',
          }
        : {
            statusCode: 409,
            code: PAYMENT_ISSUE_WITHDRAWN,
            message: 'Your answer changed while its payment was being prepared.',
          }
    );
  }

  /**
   * A request Lydia just created for a row that MOVED while it was being issued (the conditional
   * write in `issueOnlineRequest` found it no longer `pending` naming none): accused at ERROR, and
   * cancelled at Lydia so it can never be paid - its URL is never handed to the payer.
   *
   * A CANCEL THAT FAILS leaves a request that may still be paid (Lydia also sends it to the payer's
   * app). It is then NAMED on the row, conditionally on the row naming no request - the only way it
   * can have moved, since every path that moves a row naming none refuses or settles first - so the
   * row's own machinery owns it: the confirm callback reads a row by the request it names and
   * records a payment on it (`markPaid`, the late-payment rules for a released row), and a resume or
   * a switch settles it at Lydia before anything else. A row naming another request by then is
   * accused: the payment would be recorded by nothing.
   */
  private async withdrawOrphanRequest(
    submissionId: string,
    orphan: {
      requestId: string | null;
      sessionId: string | null;
      orderRef: string;
      connectAccountId: string | null;
    }
  ): Promise<void> {
    const { requestId, sessionId, connectAccountId } = orphan;
    const current = await this.submissionRepo.findOne({ where: { id: submissionId } });
    this.logger.error(
      `[Forms] issueOnlineRequest ${submissionId}: the row moved to ${current?.paymentStatus ?? 'gone'} ` +
        `while request ${requestId ?? sessionId} was issued - not handed out, cancelled at Lydia, its URL withheld`
    );
    let cancelled = false;
    if (requestId && connectAccountId) {
      try {
        const { data } = await axios.post(
          coreUrl('payments/cancel-request'),
          { requestId, connectAccountId },
          internalCoreRequestConfig()
        );
        cancelled = data?.outcome === 'cancelled';
        this.logger.log(
          `[Forms] issueOnlineRequest ${submissionId}: orphan request ${requestId} -> ${String(data?.outcome)}`
        );
      } catch (err: unknown) {
        this.logger.error(
          `[Forms] issueOnlineRequest ${submissionId}: cancelling orphan request ${requestId} failed (${err instanceof Error ? err.message : String(err)})`
        );
      }
    }
    if (cancelled) return;
    // Not provably dead at Lydia: the row names it, so its payment is recorded where any is.
    const kept = await this.submissionRepo.update(
      { id: submissionId, paymentRequestId: IsNull(), stripeSessionId: IsNull() },
      {
        stripeSessionId: sessionId,
        paymentRequestId: requestId,
        lydiaOrderRef: orphan.orderRef,
        lydiaVendorToken: connectAccountId,
      }
    );
    if (kept?.affected === 0) {
      this.logger.error(
        `[Forms] issueOnlineRequest ${submissionId}: orphan request ${requestId ?? sessionId} could not be cancelled NOR named on the row - if it is paid, nothing records it, a refund is owed`
      );
      return;
    }
    this.logger.error(
      `[Forms] issueOnlineRequest ${submissionId}: orphan request ${requestId ?? sessionId} named on the row - a confirmation records it, a resume or a switch settles it first`
    );
  }

  /**
   * The caller's own answers to a form that lets them be changed, each with the questions an edit
   * may not touch (`rowLockedItemIds`) - what the fill page reopens. Empty when the form does not
   * allow it, is anonymous, or is not open: nothing could be changed, so nothing is offered. Every
   * row that IS an answer (`answerHoldingWhere`) is listed, newest first: one on a single-answer
   * form, each separately on a form taking several.
   */
  async myEditableAnswers(formId: string, userId: string) {
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!form.allowAnswerEdit || form.anonymous || !isFormOpen(form)) {
      this.logger.debug(
        `[FORM_EDIT] no editable answer on form=${formId.slice(0, 8)}: ` +
          `switch=${form.allowAnswerEdit} anonymous=${form.anonymous} open=${isFormOpen(form)}`
      );
      return [];
    }
    const rows = await this.submissionRepo.find({
      where: answerHoldingWhere(formId, { userId }),
      order: { createdAt: 'DESC' },
    });
    return this.ownAnswerViews(form, rows);
  }

  /**
   * A respondent changes their OWN answer (owner, 2026-11-13; forms.md, "A respondent changes their
   * own answer"). The changed answer goes through the submit's checks - sizes, grids, visibility,
   * the audience's answer criterion, `required`, declared options, file ownership - and only the
   * ANSWERS move: never the price, the lines, the status, the seat or the payment request.
   *
   * - **Who**: the row's own account, on a form whose switch is on and that is not anonymous (a
   *   guest's row has no account and is never anyone's). Another person's row answers exactly what
   *   an absent one does (404 `FORM_ANSWER_NOT_FOUND`).
   * - **When**: while the form is open (`assertFormOpen`), and while the row IS an answer
   *   (`answerHoldingWhere`: not cancelled, expired or refunded).
   * - **What**: every question that touches the price is LOCKED (`rowLockedItemIds`): the stored
   *   answer stays, a payload may repeat or omit it, and one that changes it is 409
   *   `FORM_ANSWER_LOCKED` naming the question.
   * - **Admission**: only the ANSWER criterion of `submitCondition` is judged again. Who the person
   *   is (promo, formation, cotisation) was judged when they answered, and a form selling a
   *   cotisation to people without it would otherwise refuse every buyer's edit once the cotisation
   *   it sold them is held.
   * - **Concurrency**: written under the form lock then the row lock, the order `submit` and
   *   `markPaid` take them; the row is re-read there, and the locked answers are compared with the
   *   row as it is THEN - a cash validation, a payment or a retry committed meanwhile is seen.
   * - **Files**: a NEW file id is claimed as at submit (`FormFilesService.attach`); one kept is not
   *   claimed again, so its retention keeps counting from its first claim. A replaced file stays
   *   attached to this answer and goes with the existing retention purge.
   */
  async editAnswer(
    formId: string,
    submissionId: string,
    userId: string,
    answersIn: Record<string, unknown>
  ): Promise<{ submissionId: string; editedAt: Date | null }> {
    const tag = `form=${formId.slice(0, 8)} answer=${submissionId.slice(0, 8)} user=${userId.slice(0, 8)}`;
    this.logger.log(`[FORM_EDIT] edit asked ${tag}`);
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!form.allowAnswerEdit || form.anonymous) {
      this.logger.log(`[FORM_EDIT] refused ${tag}: the form does not allow it`);
      throw answerEditOff();
    }
    assertFormOpen(form);
    assertAnswerSizes(answersIn);

    // Judged OUTSIDE the locks (the profile read may call core-service), against the row as read
    // now; the write below re-reads it under its lock and re-checks every locked answer.
    const before = await this.submissionRepo.findOne({ where: { id: submissionId, formId } });
    if (!before || before.userId !== userId) {
      this.logger.log(`[FORM_EDIT] refused ${tag}: not the caller's answer`);
      throw answerNotFound();
    }
    const { stored, newFiles } = await this.judgeEdit(form, before, answersIn, tag);

    let promoted: PromotedAnswer[] = [];
    const outcome = await this.submissionRepo.manager.transaction(
      'READ COMMITTED',
      async (manager) => {
        // The association BEFORE the form: the lock order its delete takes (association first).
        await this.assertAssociationLiveUnderLock(manager, form, 'answer edit');
        await lockFormSeats(manager, formId);
        const row = await manager.findOne(Submission, {
          where: { id: submissionId, formId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!row || row.userId !== userId) throw answerNotFound();
        const isAnswer = await manager.count(Submission, {
          where: answerHoldingWhere(formId, { id: row.id }),
        });
        if (isAnswer === 0) {
          this.logger.log(`[FORM_EDIT] refused ${tag}: the row is ${row.paymentStatus}, no answer`);
          throw answerNotEditable();
        }
        // The invariant, on the row as it is NOW: every locked answer is written back unchanged. A
        // retry that re-priced the row, or a grant that locked one more question, since the read above
        // is seen here and refuses rather than overwrites.
        for (const itemId of rowLockedItemIds(form, row)) {
          if (!sameAnswer(stored[itemId], row.answers?.[itemId])) {
            this.logger.warn(`[FORM_EDIT] refused ${tag}: locked ${itemId} moved under the edit`);
            throw answerLocked(itemId);
          }
        }
        // A pick of a limited option the row did not hold takes a place of it: judged under the lock,
        // like a submit (`option-quota.ts`). A pick it already held stays, whatever the quota says now.
        await assertOptionPlaces(manager, formId, form.items ?? [], stored, {
          seats: Number(row.seats ?? 1),
          exceptSubmissionId: row.id,
          alreadyHeld: row.answers,
        });
        const claimed = newFiles.filter((file) => row.answers?.[file.itemId] !== file.fileId);
        if (claimed.length > 0) {
          await this.formFiles.attach(manager, row, formId, userId, claimed);
        }
        await manager.update(Submission, row.id, {
          answers: stored as Record<string, any>,
          editedAt: () => 'now()',
        });
        const written = await manager.findOne(Submission, {
          where: { id: row.id },
          select: { id: true, editedAt: true },
        });
        this.logger.log(
          `[FORM_EDIT] answer changed ${tag} status=${row.paymentStatus} files=${claimed.length}`
        );
        // A pick moved OFF a limited option frees a place of it: the answers waiting for it are
        // promoted in THIS transaction, as every freeing that writes a row does (`waitlist.ts`), and
        // told after the commit. Judged on the picks of the limited options only.
        const limited = quotaOptionsOf(form.items ?? []);
        // Per option, by the places it takes (`placesTakenBy`): a guest moved off a limited option
        // frees a place even when the option stays picked by another seat of the same party.
        const freed = freesAPlace(limited, row.answers, stored, Number(row.seats ?? 1));
        if (freed) {
          this.logger.log(
            `[FORM_EDIT] ${tag}: a limited option was freed - promoting the waiting list`
          );
          promoted = await promoteFromWaitlist(
            manager,
            formId,
            'answer-edit',
            this.logger,
            this.onlineCollects
          );
        }
        return { submissionId: row.id, editedAt: written?.editedAt ?? null };
      }
    );
    await this.tellPromoted(promoted);
    return outcome;
  }

  /**
   * The answers an edit WILL store, judged by the submit's own rules over the merged answer: the
   * locked questions carried from the stored row (a different value refused), every other question
   * from the payload. Also the new file answers it cites, for the write to claim.
   */
  private async judgeEdit(
    form: Form,
    row: Submission,
    answersIn: Record<string, unknown>,
    tag: string
  ): Promise<{ stored: Record<string, unknown>; newFiles: { itemId: string; fileId: string }[] }> {
    const items = form.items ?? [];
    const locked = rowLockedItemIds(form, row);
    const sent = withNormalisedGridAnswers(
      items,
      withoutBlockAnswers(items, answersIn, `edit ${tag}`)
    );
    const merged: Record<string, unknown> = { ...sent };
    for (const itemId of locked) {
      if (itemId in sent && !sameAnswer(sent[itemId], row.answers?.[itemId])) {
        this.logger.log(`[FORM_EDIT] refused ${tag}: question ${itemId} decides the price`);
        throw answerLocked(itemId);
      }
      delete merged[itemId];
      if (row.answers?.[itemId] !== undefined) merged[itemId] = row.answers[itemId];
      // What was typed beside the locked "Autre" describes the locked choice: it stays with it.
      delete merged[otherKey(itemId)];
      if (row.answers?.[otherKey(itemId)] !== undefined) {
        merged[otherKey(itemId)] = row.answers[otherKey(itemId)];
      }
    }

    const fileAnswers = fileAnswersOf(items, merged);
    const selections = answerSelections(items, merged);
    const facts = await this.factsFor(form, row.userId ?? undefined, selections);
    // Admission's ANSWER half only: who the person is was judged when they answered.
    const answerCriterion = form.submitCondition?.answer
      ? { answer: form.submitCondition.answer }
      : null;
    this.assertMaySubmit({ ...form, submitCondition: answerCriterion } as Form, facts);

    const visible = visibleItemIds(items, facts);
    const editable = new Set([...visible].filter((id) => !locked.has(id)));
    // Formats are judged on the answers this edit CHANGES: an old answer that no longer fits (the
    // format was added after it, or tightened) must not block the correction of another question.
    const changed = new Set(
      [...editable].filter((id) => !sameAnswer(merged[id], row.answers?.[id]))
    );
    assertDeclaredOptionAnswers(items, merged as never, editable, form.priceMatrix);
    // As at submit, an answer the person cannot see is not kept - except a locked one, which is
    // what was priced and stays whatever their profile says today.
    const declared = new Set(items.map((item) => item.id));
    // The submit's own rules over what is stored: formats judged on the questions that can change,
    // empty answers stored as absent.
    const stored = dropEmptyAnswers(
      settleAnswerFormats(
        items,
        settleAnswerNotes(
          items,
          settleGuestMenus(
            items,
            Object.fromEntries(
              Object.entries(merged).filter(
                ([key]) => !declared.has(key) || visible.has(key) || locked.has(key)
              )
            ),
            new Set([...visible, ...locked]),
            Number(row.seats ?? 1),
            row.answers
          ),
          new Set([...visible, ...locked])
        ),
        changed
      )
    );
    for (const item of items) {
      if (!editable.has(item.id) || isProductGridItem(item)) continue;
      if (item.required && !isQuestionAnswered(item, stored[item.id])) {
        this.logger.log(`[FORM_EDIT] refused ${tag}: required ${item.id} left empty`);
        throw formRefusal(FORM_ANSWER_MISSING, `Missing required field: ${item.label}`, item.id);
      }
    }
    const newFiles = fileAnswers.filter(
      (file) => file.itemId in stored && row.answers?.[file.itemId] !== file.fileId
    );
    const dropped = Object.keys(merged).length - Object.keys(stored).length;
    this.logger.debug(
      `[FORM_EDIT] judged ${tag}: ${locked.size} locked, ${dropped} hidden answer(s) dropped, ` +
        `${newFiles.length} new file(s)`
    );
    return { stored, newFiles };
  }

  /**
   * Settles, at the provider, the request a live pending row is waiting on, before anything else
   * is issued for that row (a new request on a retry, a switch to cash) or the row is cancelled by
   * its submitter (D2). Answers `free` when the request can no longer be paid, or `paid` when it
   * WAS paid - the row is then marked paid here (`markPaid`, as the callback would) and the caller
   * stops. Throws `PREVIOUS_PAYMENT_OPEN` (409) whenever that cannot be established:
   *
   * - Lydia's cancel answers error 2 (`already-settled`) for a request already processed - measured
   *   on cancelled and expired ones, and very probably the same for a PAID one. So error 2 is never
   *   read as "nobody paid": `request/state` (by the uuid) tells `paid` from `declined` and
   *   `cancelled-or-expired`, both of which free the row; `open` and `unknown` refuse.
   * - A row naming NO request is one whose request is being issued right now (`submit` clears the
   *   ids in its transaction and writes the new ones once the provider answers; a failed issue
   *   releases the row, `releaseUnissuedRow`). Issuing another would leave two payable requests.
   * - A row written before migration 084 names only the uuid: it cannot be cancelled (`request/
   *   cancel` takes the numeric id), so it is settled only if its state is already closed or paid.
   * - Any failure to reach the provider: refusing is the one answer that cannot double-charge.
   */
  private async settleOpenRequest(row: Submission, form: Form): Promise<'free' | 'paid'> {
    const settled = await this.settleRequestAtProvider(row, form);
    if (settled === 'free') return 'free';
    const requestId = row.paymentRequestId;
    const sessionId = row.stripeSessionId;
    // The person paid the request they are now retrying: the answer is paid, and a second request
    // would charge them twice. Recorded as the callback would record it.
    this.logger.log(
      `[Forms] submission ${row.id}: request ${requestId ?? sessionId} was PAID before the retry - marked paid, no new request issued`
    );
    try {
      await this.markPaid(row.id, requestId ?? sessionId ?? undefined);
    } catch (err: unknown) {
      throw this.previousPaymentOpen(row.id, err instanceof Error ? err.message : String(err));
    }
    return 'paid';
  }

  /**
   * Reads EVERY older row of the person on a form that names no request but holds an order_ref
   * (`intend`) - `pending` PAST ITS HOLD (enforced in the query; a live row is refused as the
   * payment in progress and never read), `expired` or
   * `cancelled` - before a fresh submit opens another payment. All are read, so one cannot hide
   * another: a payment found made is recorded (the id of the first is answered `alreadyPaid`), a row
   * still open or unreadable refuses the submit, and a row read `free` (dead, never payable again)
   * has its order_ref and Business dropped, so it stops being a candidate and is not read again by
   * every later submit. Answers the id of the paid row, or null when the submit may proceed.
   */
  private async settleOlderUnnamedRows(
    formId: string,
    userId: string,
    exceptId: string | undefined
  ): Promise<string | null> {
    const base = {
      formId,
      userId,
      paymentMethod: IsNull(),
      paymentRequestId: IsNull(),
      stripeSessionId: IsNull(),
    };
    const select = {
      id: true,
      formId: true,
      userId: true,
      paymentStatus: true,
      paymentRequestedAt: true,
      lydiaOrderRef: true,
      lydiaVendorToken: true,
    } as const;
    // READ FIRST, BEFORE `held`, and that order is the determinism: each query has its own `now()`, so
    // a pending row whose hold lapses between the two is in BOTH sets (and answers `OPEN`, a retry
    // later finds it held), never in NEITHER (which would open a second payment over its request).
    // A live row of the person that is not the caller's own reused one (a double submit: the other
    // press created it after this one read `previous`): the payment IN PROGRESS, never read here.
    const live = (
      await this.submissionRepo.find({
        where: { ...base, ...livePendingWhere(formId, { userId }) },
      })
    ).filter((r) => r.id !== exceptId);
    // THE HOLD IS IN THE QUERY: a `pending` candidate must be past its hold. A row still live may be
    // mid-call (its order_ref written, its request not yet landed at Lydia): a read would find
    // nothing, and dropping its ref would lose the only way to find what that call may leave.
    const held = (
      await this.submissionRepo.find({
        where: [
          { ...base, paymentStatus: In(['expired', 'cancelled']) },
          {
            ...base,
            paymentStatus: 'pending',
            paymentRequestedAt: Raw((column) => `${column} <= ${PENDING_HOLD_CUTOFF_SQL}`),
          },
        ],
        select,
      })
    ).filter((r) => r.id !== exceptId && !!r.lydiaOrderRef && !!r.lydiaVendorToken);
    let paidId: string | null = null;
    let blocked: { row: Submission; orderRef: string; read: UnpaidRead } | null = null;
    for (const row of held) {
      this.logger.debug(
        `[Forms] submit: an older answer ${row.id} may hold an unnamed request - read at Lydia first`
      );
      const read = await this.readByOrderRef(
        row.id,
        row.lydiaOrderRef!,
        row.lydiaVendorToken!,
        'submit',
        { clearWhenFree: true }
      );
      if (read === 'paid') paidId ??= row.id;
      else if (read !== 'free') blocked ??= { row, orderRef: row.lydiaOrderRef!, read };
    }
    if (paidId) return paidId;
    if (live.length > 0) {
      throw this.previousPaymentOpen(
        live[0].id,
        'another press of this person has a payment being issued right now'
      );
    }
    if (blocked) throw await this.paymentUnverified(blocked.row, blocked.orderRef, blocked.read);
    return null;
  }

  /**
   * An EARLIER request past its hold that still reads open, unknown or unreadable: a counted WARN
   * naming the row and how long it has been stuck (`ISSUE_UNKNOWN_STUCK_TAG`, the age on the
   * DATABASE clock) and the typed 409 `PREVIOUS_PAYMENT_UNVERIFIED`, which promises no wait. The way
   * out is the form's organisers (they may delete the row once it is `expired`); there is no manager
   * notice for it - the only organiser notice of forms is the over-capacity alert, whose type and
   * wording mean "a refund is owed", and a new type would be a new channel.
   */
  private async paymentUnverified(
    row: Submission,
    orderRef: string,
    read: UnpaidRead
  ): Promise<ConflictException> {
    const refusal = new ConflictException({
      statusCode: 409,
      code: PREVIOUS_PAYMENT_UNVERIFIED,
      message: 'A previous payment of this answer could not be verified with Lydia.',
    });
    if (read.unreadableCause !== undefined) {
      // ONE line, and not a stuck request: Lydia could not be asked (a transient outage of core or
      // Lydia). The next try asks again.
      this.logger.warn(
        `${ISSUE_UNKNOWN_UNREADABLE_TAG} submission ${row.id}: the read of ${orderRef} failed ` +
          `(${read.unreadableCause}) - refused, to be read again on the next try`
      );
      return refusal;
    }
    let stuckMinutes: number | null = null;
    try {
      const [aged] = (await this.submissionRepo.manager.query(
        `SELECT round(EXTRACT(EPOCH FROM (now() - "paymentRequestedAt")) / 60) AS "ageMinutes" FROM submissions WHERE id = $1`,
        [row.id]
      )) as Array<{ ageMinutes: string | number | null }>;
      stuckMinutes = aged?.ageMinutes == null ? null : Math.max(0, Number(aged.ageMinutes));
    } catch (err: unknown) {
      // The age is only a figure for the report, but a failing database read is a defect: accused.
      this.logger.error(
        `${ISSUE_UNKNOWN_STUCK_TAG} submission ${row.id}: the age of the stuck request could not be read (${err instanceof Error ? err.message : String(err)})`
      );
    }
    this.logger.warn(
      `${ISSUE_UNKNOWN_STUCK_TAG} submission ${row.id}: the request ${orderRef} still reads ` +
        `${read.reason} at Lydia, ${stuckMinutes ?? 'an unknown number of'} minutes after its ` +
        `payment was started - refused until it ends or a manager deletes the row`
    );
    return refusal;
  }

  /**
   * Settles the request a row naming NONE may still hold at Lydia, before a new one is issued: its
   * issuing call failed after it was sent, or the process died between the call and the write that
   * names the request (`issue-unknown` or not - the order_ref, written BEFORE the call by
   * `issueOnlineRequest`, is the evidence, never the origin). Lydia is asked for the state of the
   * request carrying that order_ref (`payments/request-state`, by `orderRef`):
   *
   * - `not-found` (the call never reached Lydia), `declined` or `cancelled-or-expired`: nothing can
   *   be paid, `free` - a new request may go;
   * - `paid`: the answer is recorded paid (`markPaid`, settled by the order_ref) and NO new request
   *   is issued (`paid`);
   * - `open`, `unknown`, or any failure to read: `PREVIOUS_PAYMENT_OPEN`. An open request is never
   *   cancelled here (the read names no request id to cancel by): it dies on its own within
   *   `PAYMENT_REQUEST_LIFETIME_SECONDS`, shorter than the seat hold, so the next try finds it
   *   expired. One that does NOT die is a counted WARN naming the row and how long it has been
   *   stuck (`ISSUE_UNKNOWN_STUCK_TAG`), never a silent refusal.
   *
   * Idempotence comes from the row (the order_ref it holds) and from Lydia's word, never a clock.
   */
  private async settleIssueUnknown(
    row: Submission,
    orderRef: string,
    connectAccountId: string,
    opts: { withinHold: boolean; clearWhenFree?: boolean } = { withinHold: false }
  ): Promise<'free' | 'paid'> {
    // `clearWhenFree` is the CALLER's: a resume clears the ref itself with the ids it clears, and a
    // row still within its hold must keep its ref (a read before its call lands finds nothing).
    const read = await this.readByOrderRef(row.id, orderRef, connectAccountId, 'resume', {
      clearWhenFree: !!opts.clearWhenFree && !opts.withinHold,
    });
    if (read === 'free' || read === 'paid') return read;
    if (opts.withinHold) {
      // Still within its hold, an open request is the payment IN PROGRESS, not a stuck one: only a
      // payment found made matters here, and nothing is accused - and the member is told to wait.
      if (read.unreadableCause !== undefined) {
        // `readByOrderRef` no longer logs it: ONE line here carries the cause.
        this.logger.warn(
          `${ISSUE_UNKNOWN_UNREADABLE_TAG} submission ${row.id}: the read of ${orderRef} failed ` +
            `(${read.unreadableCause}) - refused, to be read again on the next try`
        );
      }
      throw this.previousPaymentOpen(row.id, `the request ${orderRef} is ${read.reason}`);
    }
    throw await this.paymentUnverified(row, orderRef, read);
  }

  /**
   * A request read dead can never be paid: its order_ref and Business are dropped, so the row stops
   * being read, and an `issue-unknown` origin - what that request made unknown - goes with it.
   * CONDITIONAL on the row still naming no request and still holding THIS order_ref (a newer attempt's
   * is never dropped). Only a caller whose row is past its hold asks for it (`clearWhenFree`): on a
   * row still being issued, a read before the call lands would find nothing and drop the very ref the
   * call needs.
   */
  private async dropSettledOrderRef(submissionId: string, orderRef: string): Promise<void> {
    // ONE statement: the ref, the Business and the `issue-unknown` origin go together or not at all.
    const dropped = await this.submissionRepo.update(
      {
        id: submissionId,
        paymentRequestId: IsNull(),
        stripeSessionId: IsNull(),
        lydiaOrderRef: orderRef,
      },
      {
        lydiaOrderRef: null,
        lydiaVendorToken: null,
        paymentCancelOrigin: () =>
          `CASE WHEN "paymentCancelOrigin" = 'issue-unknown' THEN NULL ELSE "paymentCancelOrigin" END`,
      }
    );
    if (dropped?.affected) {
      this.logger.log(
        `[Forms] submission ${submissionId}: ${orderRef} read dead - dropped, the row is no longer read`
      );
    }
  }

  /**
   * The ONE read of a request by the order_ref a row holds, and the recording of a payment it finds
   * made (`markPaid`, settled by the order_ref; the origin is cleared). Answers `free` (nothing can
   * be paid), `paid` (recorded) or `{ reason }` (open, unknown, unreadable: nothing decided). A
   * payment Lydia says was made that this service cannot record is accused at ERROR - "paid,
   * nothing records it, refund owed" - and rethrown, so a callback is retried and a resume refuses
   * loudly instead of leaving a charge no row carries.
   */
  private async readByOrderRef(
    submissionId: string,
    orderRef: string,
    connectAccountId: string,
    by: string,
    opts: { clearWhenFree: boolean } = { clearWhenFree: false }
  ): Promise<'free' | 'paid' | UnpaidRead> {
    this.logger.debug(`[Forms] ${by} ${submissionId}: reading the unnamed request by ${orderRef}`);
    let state: RequestState | 'not-found';
    let raw = '';
    try {
      const { data } = await axios.post(
        coreUrl('payments/request-state'),
        { orderRef, connectAccountId },
        internalCoreRequestConfig()
      );
      state = data?.state === 'not-found' ? 'not-found' : toRequestState(data?.state);
      raw = typeof data?.raw === 'string' ? data.raw : '';
    } catch (err: unknown) {
      // NOT logged here: the caller that refuses on it says it ONCE, as an unreadable read and not
      // as a request stuck open (`paymentUnverified`).
      return {
        reason: 'unreadable',
        unreadableCause: err instanceof Error ? err.message : String(err),
      };
    }
    if (state === 'not-found') {
      this.logger.log(`[Forms] ${by} ${submissionId}: Lydia holds no request with ${orderRef}`);
      if (opts.clearWhenFree) await this.dropSettledOrderRef(submissionId, orderRef);
      return 'free';
    }
    if (state !== 'paid') {
      if (SETTLED_REFUSED_REQUEST_STATES.has(state)) {
        this.logger.log(`[Forms] ${by} ${submissionId}: the unnamed request is already ${state}`);
        if (opts.clearWhenFree) await this.dropSettledOrderRef(submissionId, orderRef);
        return 'free';
      }
      return { reason: `${state} (code ${raw})` };
    }
    this.logger.log(`[Forms] ${by} ${submissionId}: the unnamed request WAS PAID (${orderRef})`);
    try {
      await this.markPaid(submissionId, orderRef);
      await this.submissionRepo.update(submissionId, { paymentCancelOrigin: null });
    } catch (err: unknown) {
      this.logger.error(
        `[Forms] ${by} submission ${submissionId}: request ${orderRef} is PAID at Lydia and nothing ` +
          `records it (${err instanceof Error ? err.message : String(err)}) - paid, nothing records it, refund owed`
      );
      throw err;
    }
    return 'paid';
  }

  /**
   * `settleOpenRequest`'s conversation with the provider, and NOTHING written: `free` (the request
   * can no longer be paid) or `paid` (it was - the CALLER records it), else `PREVIOUS_PAYMENT_OPEN`.
   * Writes nothing so a caller may hold the submission's row lock across it (`switchToCash`): a
   * `markPaid` from inside would queue on that very lock.
   */
  private async settleRequestAtProvider(row: Submission, form: Form): Promise<'free' | 'paid'> {
    const requestId = row.paymentRequestId;
    const sessionId = row.stripeSessionId;
    if (!requestId && !sessionId) {
      throw this.previousPaymentOpen(row.id, 'its request is being issued');
    }
    // The Business the request was ISSUED to, not the form's payee now: a delegation revoked or
    // moved meanwhile leaves the request payable on the first one (owner review of #2967).
    const connectAccountId = form.associationId
      ? await requestAccountOf(this.submissionRepo, row.id, 'settleOpenRequest')
      : null;
    if (!connectAccountId) {
      throw this.previousPaymentOpen(row.id, 'the row records no Business to cancel it with');
    }
    try {
      if (requestId) {
        const { data } = await axios.post(
          coreUrl('payments/cancel-request'),
          { requestId, connectAccountId },
          internalCoreRequestConfig()
        );
        if (data?.outcome === 'cancelled') {
          this.logger.log(`[Forms] submission ${row.id}: request ${requestId} cancelled`);
          return 'free';
        }
        if (data?.outcome !== 'already-settled') {
          throw new Error(`unexpected cancel outcome ${JSON.stringify(data?.outcome)}`);
        }
      }
      if (!sessionId) throw new Error('no request_uuid to read the state by');
      const { state, raw } = await this.readRequestState(sessionId, connectAccountId);
      if (SETTLED_REFUSED_REQUEST_STATES.has(state)) {
        // Declined by the payer, or cancelled / expired: nothing is payable, a new request may go.
        this.logger.log(`[Forms] submission ${row.id}: request ${sessionId} already ${state}`);
        return 'free';
      }
      if (state === 'paid') {
        this.logger.log(`[Forms] submission ${row.id}: request ${sessionId} was PAID`);
        return 'paid';
      }
      throw new Error(`request ${sessionId} is ${state} (code ${raw})`);
    } catch (err: unknown) {
      throw this.previousPaymentOpen(row.id, err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Reads a request's state through core-service `payments/request-state` (uuid + the Business's
   * vendor token), typed at the boundary (`toRequestState`): the callers decide on the type and
   * never on core's raw code, which is only carried for their log. A failed call throws.
   */
  private async readRequestState(
    sessionId: string,
    connectAccountId: string
  ): Promise<{ state: RequestState; raw: string }> {
    const { data } = await axios.post(
      coreUrl('payments/request-state'),
      { sessionId, connectAccountId },
      internalCoreRequestConfig()
    );
    const state = toRequestState(data?.state);
    const raw = typeof data?.raw === 'string' ? data.raw : '';
    // core already WARNs an unknown provider code; this one is a WIRE mismatch (an older core
    // answering `closed` mid-deploy, a missing field), which nothing else would report.
    if (state === 'unknown' && data?.state !== 'unknown') {
      this.logger.warn(
        `[Forms] request ${sessionId}: core answered a state this service does not know (${JSON.stringify(data?.state ?? null)}, code ${raw}) - treated as neither paid nor settled`
      );
    }
    return { state, raw };
  }

  /**
   * ONE ANSWER PER PERSON on a single-answer form, read from the submissions table (never a client
   * flag). A submit after a PAID answer used to insert a new row and issue a new request/do - a
   * second charge for one answer. EVERY row that counts as an answer (`answerHoldingWhere`) is
   * read, not the newest one: an older paid row hidden behind a newer live pending one must still
   * refuse. `excludeId` is the live pending row a retry reuses, which is not "another answer"; a
   * cancelled or expired row (declined, cancelled or expired request) is no answer at all.
   *
   * Refused at INFO: a second tab, a back button or a double tap past the page's own guard is
   * expected, and nothing has been issued yet. A real double charge is accused by `markPaid`.
   */
  private async assertNoOtherAnswer(
    manager: EntityManager,
    formId: string,
    userId: string,
    excludeId: string | undefined
  ): Promise<void> {
    const answers = await manager.find(Submission, {
      where: answerHoldingWhere(formId, { userId }),
    });
    const other = answers.find((answer) => answer.id !== excludeId);
    if (!other) return;
    this.logger.log(
      `[Forms] submit refused on form ${formId}: submission ${other.id} (${other.paymentStatus}) already answers for this person - no request issued`
    );
    throw new ConflictException({
      statusCode: 409,
      code: ALREADY_ANSWERED,
      message: 'You have already answered this form.',
    });
  }

  /**
   * A refusal for want of a place (`FORM_FULL`, `OPTION_FULL`) raised BEFORE the row's open payment
   * request is settled must not speak first: the payer may have PAID that request (a lost callback),
   * and would read "no place left" for money that left their account - and might pay again. So the
   * request is READ (read-only, never cancelled) before the refusal is answered:
   * - read PAID: recorded as a callback would record it (`markPaid`: over capacity, a refund owed)
   *   and `true` is answered, the caller answers `alreadyPaid`;
   * - read open, declined or cancelled: the refusal stands (rethrown, nothing was paid);
   * - a request that can NEVER be read (no uuid, no Business): `PREVIOUS_PAYMENT_UNVERIFIED`, which
   *   promises no wait and sends the payer to the organisers;
   * - the read FAILS now or answers `unknown`: the state is UNKNOWN, answered as
   *   `settleRequestAtProvider` answers one - `PREVIOUS_PAYMENT_OPEN`, never "full".
   * A row naming no request has nothing to read: the refusal stands.
   */
  private async paidBeforeFullRefusal(
    row: Submission,
    form: Form,
    refusal: unknown
  ): Promise<boolean> {
    const code =
      refusal instanceof BadRequestException
        ? (refusal.getResponse() as { code?: string })?.code
        : undefined;
    if (
      (code !== OPTION_FULL && code !== FORM_FULL) ||
      (!row.paymentRequestId && !row.stripeSessionId)
    ) {
      throw refusal;
    }
    this.logger.log(
      `[Forms] ${row.id}: refused ${code} before settling, but the row names a request: reading it first`
    );
    // CAN NEVER BE READ (a request with no uuid to read it by - written before migration 084 - or
    // no recorded Business): retrying changes nothing, so no "try again in 30 minutes". Answered as
    // the older-unverified rows elsewhere are (`paymentUnverified`): a typed 409 that promises no
    // wait and sends the payer to the organisers. ONE WARN, ours: the Business is read here without
    // `requestAccountOf`, whose own warning would say the same thing twice.
    const business = form.associationId
      ? await this.submissionRepo.findOne({
          where: { id: row.id },
          select: { id: true, lydiaVendorToken: true },
        })
      : null;
    const connectAccountId = business?.lydiaVendorToken ?? null;
    if (!connectAccountId || !row.stripeSessionId) {
      this.logger.warn(
        `[Forms] submission ${row.id}: refused ${code}, but its request can NEVER be read ` +
          `(${!row.stripeSessionId ? 'no request_uuid' : 'no recorded Business'}) - a payment may exist ` +
          `unseen, the payer is sent to the organisers`
      );
      throw new ConflictException({
        statusCode: 409,
        code: PREVIOUS_PAYMENT_UNVERIFIED,
        message: 'A previous payment of this answer could not be verified with Lydia.',
      });
    }
    // CANNOT BE READ NOW (a failed call): the state is unknown, the next try asks again.
    let state: RequestState;
    try {
      ({ state } = await this.readRequestState(row.stripeSessionId, connectAccountId));
    } catch (err: unknown) {
      throw this.previousPaymentOpen(row.id, err instanceof Error ? err.message : String(err));
    }
    if (state === 'unknown') {
      throw this.previousPaymentOpen(
        row.id,
        `request ${row.stripeSessionId} is in an unknown state`
      );
    }
    if (state !== 'paid') throw refusal;
    this.logger.log(
      `[Forms] submission ${row.id}: request ${row.stripeSessionId} was PAID - recorded, never refused as ${code}`
    );
    try {
      await this.markPaid(row.id, row.paymentRequestId ?? row.stripeSessionId ?? undefined);
    } catch (err: unknown) {
      throw this.previousPaymentOpen(
        row.id,
        `recording the paid request failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return true;
  }

  /** The typed refusal of `settleOpenRequest`, logged at WARN with its reason. */
  private previousPaymentOpen(submissionId: string, reason: string): ConflictException {
    this.logger.warn(
      `[Forms] submission ${submissionId}: previous payment request still open (${reason}) - refused`
    );
    return new ConflictException({
      statusCode: 409,
      code: PREVIOUS_PAYMENT_OPEN,
      message:
        'The previous payment request is still open. Try again once it has expired, at most 30 minutes after it was started.',
    });
  }

  /**
   * What a `pending` row whose payment request could not be issued becomes - decided by what is
   * KNOWN of the request, and never at the expense of a place the failure was not the person's:
   *
   * - `unissued` (refused before Lydia created anything): nothing is payable, so the row must not
   *   hold a seat it cannot be paid for, and a row naming no request would otherwise read as "being
   *   issued" to the next retry. It is `cancelled` (resumable) - EXCEPT a PROMOTED answer
   *   (`promotedAt`, `waitlist.ts`), which goes back to `payment_due`: its place was given by the
   *   waiting list, and Canari failing to ask for the payment is no reason to give it to the next
   *   in line (owner decision of 2026-11-23 frees a place on a refused or expired payment only). Its
   *   hold is counted from its PROMOTION again, never from the resume that tried, so it ends at a
   *   fixed time however often the person retries.
   * - `issue-unknown` (the call was sent and failed, so a request may exist at Lydia that the row
   *   does not name): the row STAYS `pending`, holding its seat until its hold lapses (the expiry
   *   job then frees it and promotes the next in line), and is marked `issue-unknown` so no resume
   *   is offered (`resumeRowRefusal`): freeing the seat at once would promote the next in line into
   *   a place that payable request may still claim.
   *
   * A row that DOES name a request, or is no longer `pending`, is left alone.
   */
  private async releaseUnissuedRow(
    submissionId: string,
    origin: 'unissued' | 'issue-unknown' = 'unissued'
  ): Promise<void> {
    const namesNone = (s: Submission) => !s.paymentRequestId && !s.stripeSessionId;
    if (origin === 'issue-unknown') {
      const kept = await this.submissionRepo
        .createQueryBuilder()
        .update()
        .set({ paymentCancelOrigin: 'issue-unknown' })
        .where('id = :id', { id: submissionId })
        .andWhere('"paymentStatus" = :pending', { pending: 'pending' })
        .andWhere('"paymentRequestId" IS NULL AND "stripeSessionId" IS NULL')
        .execute();
      if (kept.affected) {
        this.logger.warn(
          `[Forms] submission ${submissionId} kept pending: the issuing call failed after it was sent - ` +
            `its outcome at Lydia is unknown, the seat is held until the hold lapses, no resume is offered`
        );
      } else {
        this.logger.log(
          `[Forms] submission ${submissionId} left as is after an unknown issue: no longer pending, or it names a request`
        );
      }
      return;
    }
    // Nothing exists at Lydia: the order_ref and Business recorded before the call name nothing, and
    // are dropped so the row is not read at Lydia for a request that never was.
    await this.submissionRepo.update(
      {
        id: submissionId,
        paymentStatus: 'pending',
        paymentRequestId: IsNull(),
        stripeSessionId: IsNull(),
      },
      { lydiaOrderRef: null, lydiaVendorToken: null }
    );
    const head = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: { id: true, promotedAt: true },
    });
    if (head?.promotedAt) {
      const restored = await this.moveLockedSubmission(submissionId, 'pending', PAYMENT_DUE, {
        named: namesNone,
        holdFromPromotion: true,
      });
      if (typeof restored === 'object') {
        this.logger.log(
          `[WAITLIST] ${submissionId.slice(0, 8)} back to ${PAYMENT_DUE}: its payment request could ` +
            'not be issued, and a promoted answer keeps its place'
        );
      }
      return;
    }
    const outcome = await this.moveLockedSubmission(submissionId, 'pending', 'cancelled', {
      named: namesNone,
      cancelledBy: origin,
    });
    if (typeof outcome === 'object') {
      this.logger.log(`[Forms] submission ${submissionId} released: no payment request was issued`);
    }
  }

  /**
   * What a failed issue leaves of its row, by the payment it carried: the first (or only) payment
   * releases the `pending` answer (`releaseUnissuedRow`), the BALANCE of a plan only gives its claim
   * back - the answer is `paid_deposit` and keeps its seat whatever happens to the second request.
   */
  private async releaseUnissued(
    submissionId: string,
    part: 'deposit' | 'balance' | undefined,
    origin: 'unissued' | 'issue-unknown'
  ): Promise<void> {
    if (part !== 'balance') return this.releaseUnissuedRow(submissionId, origin);
    if (origin === 'issue-unknown') {
      // The call was sent and failed: a payable request may exist that the row does not name. The row
      // keeps its claim (`balanceRequestedAt`) and its order_ref: no second request is issued until
      // the claim's hold lapses, then the next press READS that order_ref at Lydia first.
      this.logger.warn(
        `[Forms] balance of submission ${submissionId}: the issuing call failed after it was sent - its outcome at Lydia is unknown, ` +
          'no new request until the hold lapses and the order_ref has been read'
      );
      return;
    }
    // Nothing exists at Lydia: the claim goes back, so the member may press again at once.
    const released = await this.submissionRepo
      .createQueryBuilder()
      .update()
      .set({ lydiaOrderRef: null, lydiaVendorToken: null, balanceRequestedAt: null })
      .where('id = :id', { id: submissionId })
      .andWhere('"paymentStatus" = :s', { s: 'paid_deposit' })
      .andWhere('"paymentRequestId" IS NULL AND "stripeSessionId" IS NULL')
      .andWhere('"balancePaidAt" IS NULL')
      .execute();
    this.logger.log(
      `[Forms] balance of submission ${submissionId}: no request was issued - ${released.affected ? 'claim given back' : 'row already moved, left as is'}`
    );
  }

  /** Whether a refund of any payment of this answer is still `pending` (durable: its row, not a clock). */
  private async pendingRefundOf(submissionId: string, manager: EntityManager): Promise<boolean> {
    const rows = (await manager.query(
      `SELECT 1 FROM lydia_refunds r JOIN purchase_records pr ON pr.id = r."purchaseRecordId"
        WHERE pr."submissionId" = $1 AND r.status = 'pending' LIMIT 1`,
      [submissionId]
    )) as unknown[];
    return rows.length > 0;
  }

  /**
   * What a balance claim left behind is settled at Lydia BEFORE anything else is done for the row (a
   * new request, a refund): a request the member walked away from is cancelled or read dead, one read
   * PAID is recorded (`markPaid`); a claim naming no request is a request being issued, refused while
   * its hold runs (`PAYMENT_IN_PROGRESS`) and READ by its order_ref once it lapsed. Answers `paid`, or
   * `open-closed` when nothing payable remains. The ONE settle `payBalance` and a refund share.
   */
  private async settlePreviousBalanceRequest(
    row: Submission,
    form: Form,
    business: Pick<Submission, 'lydiaOrderRef' | 'lydiaVendorToken'> | null
  ): Promise<'paid' | 'open-closed'> {
    if (row.paymentRequestId || row.stripeSessionId) {
      return (await this.settleOpenRequest(row, form)) === 'paid' ? 'paid' : 'open-closed';
    }
    if (await this.balanceClaimLive(row.id)) {
      throw this.resumeRefused(row.id, row.paymentStatus, PAYMENT_IN_PROGRESS);
    }
    if (business?.lydiaOrderRef) {
      const read = await this.settleIssueUnknown(
        row,
        business.lydiaOrderRef,
        business.lydiaVendorToken ?? '',
        { withinHold: false, clearWhenFree: true }
      );
      if (read === 'paid') return 'paid';
    }
    return 'open-closed';
  }

  /**
   * A balance request Lydia reads dead (`declined`, `cancelled-or-expired`): only the CLAIM is given
   * back - the ids and the claim stamp, conditional on the row still naming that very request and
   * still being `paid_deposit` - so the answer keeps its seat and the member may ask again. Answers
   * whether the row moved.
   */
  async releaseDeadBalanceRequest(
    submissionId: string,
    sessionId: string,
    state: RequestState
  ): Promise<boolean> {
    const done = await this.submissionRepo
      .createQueryBuilder()
      .update()
      .set({
        paymentRequestId: null,
        stripeSessionId: null,
        lydiaOrderRef: null,
        lydiaVendorToken: null,
        balanceRequestedAt: null,
      })
      .where('id = :id', { id: submissionId })
      .andWhere('"paymentStatus" IN (:...s)', { s: ['paid_deposit', 'refunded'] })
      .andWhere('"stripeSessionId" = :sid', { sid: sessionId })
      .andWhere('"balancePaidAt" IS NULL')
      .execute();
    this.logger.log(
      `[Forms] balance request ${sessionId} of answer ${submissionId} is ${state} at the provider - ${done.affected ? 'claim given back, the seat is kept' : 'row already moved, left as is'}`
    );
    return !!done.affected;
  }

  /**
   * BEFORE A REFUND OF AN ANSWER PAID IN TWO TIMES (`RefundsService`, through `FormBalanceSettlement`):
   * the balance request the member may still hold open is settled at Lydia, so a refund that frees the
   * seat never leaves a payable request behind it (a payment on it would land on an answer holding
   * nothing, with no purchase record). Read PAID it is recorded now (the refund then goes on with the
   * balance a held part); cancelled or read dead it is cleared from the row. A request being issued
   * this very moment refuses the refund with `PAYMENT_IN_PROGRESS` (the manager repeats it).
   */
  async settleBalanceBeforeRefund(submissionId: string): Promise<void> {
    this.logger.log(`[Forms] refund of answer ${submissionId}: settling its balance request first`);
    const row = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!row || row.paymentStatus !== 'paid_deposit' || !row.balanceRequestedAt) {
      this.logger.debug(
        `[Forms] refund of answer ${submissionId}: no open balance request (${row?.paymentStatus ?? 'row gone'})`
      );
      return;
    }
    const form = await this.formRepo.findOne({ where: { id: row.formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const business = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: { id: true, lydiaVendorToken: true, lydiaOrderRef: true },
    });
    const settled = await this.settlePreviousBalanceRequest(row, form, business);
    if (settled === 'paid') {
      this.logger.log(
        `[Forms] refund of answer ${submissionId}: its balance request was PAID - recorded, the refund goes on with both parts held`
      );
      return;
    }
    const cleared = await this.submissionRepo
      .createQueryBuilder()
      .update()
      .set({
        paymentRequestId: null,
        stripeSessionId: null,
        lydiaOrderRef: null,
        lydiaVendorToken: null,
        balanceRequestedAt: null,
      })
      .where('id = :id', { id: submissionId })
      .andWhere('"paymentStatus" = :s', { s: 'paid_deposit' })
      .andWhere('"balancePaidAt" IS NULL')
      .execute();
    this.logger.log(
      `[Forms] refund of answer ${submissionId}: its balance request is closed at Lydia - ${cleared.affected ? 'claim cleared' : 'row already moved, left as is'}`
    );
  }

  /**
   * PAYS THE BALANCE OF AN ANSWER PAID IN TWO TIMES (G-DEPOSIT, `form-instalments.ts`): a NEW Lydia
   * request for what remains, issued on the member's demand and reminded before the form's date.
   * Only the submitter; the answer must hold its seat on its deposit (`paid_deposit`).
   *
   * NEVER TWO PAYABLE REQUESTS FOR ONE BALANCE, from durable state and Lydia's word, as a resume:
   * - the balance request already issued is SETTLED at Lydia first (`settleOpenRequest`): cancelled or
   *   read dead it can never be paid; read PAID the answer is `paid` and nothing new is issued;
   * - a claim (`balanceRequestedAt`) naming no request is a request being issued now, refused while its
   *   hold runs (`PAYMENT_IN_PROGRESS`), READ by its order_ref once the hold lapsed (the issue's outcome
   *   was unknown);
   * - under the form's seat lock and the row's, the row must still be the one read, and the claim is
   *   written in the same transaction as the ids are cleared.
   * The seat is NOT judged again: the answer holds it from the deposit, and NOTHING here cancels it.
   */
  async payBalance(
    submissionId: string,
    callerId: string,
    input: { payerEmail?: string; successUrl?: string; cancelUrl?: string }
  ): Promise<SubmitOutcome> {
    this.logger.debug(`[Forms] payBalance ${submissionId} by ${callerId.slice(0, 8)}`);
    const row = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!row || !row.userId || row.userId !== callerId) {
      throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    }
    if (phaseOf(row) === 'settled' && row.paymentStatus === 'paid') {
      this.logger.log(`[Forms] payBalance ${submissionId}: already paid in full`);
      return { submissionId, alreadyPaid: true };
    }
    if (!balanceAskable(row)) {
      this.logger.log(
        `[Forms] payBalance ${submissionId} refused: ${row.paymentStatus}, phase ${phaseOf(row)}`
      );
      throw new ConflictException(formAreaRefusal('FORM_BALANCE_NOT_ASKABLE'));
    }
    const form = await this.formRepo.findOne({ where: respondentFormWhere(row.formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    await this.assertRespondentReach(form, callerId);
    if (!acceptsOnline(form)) {
      this.logger.log(`[Forms] balance refused on ${formTag(form)}: online not offered`);
      throw new ConflictException({
        statusCode: 409,
        code: FORM_ONLINE_PAYMENT_NOT_OFFERED,
        message: 'This form is paid in cash only.',
      });
    }
    const business = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: { id: true, lydiaVendorToken: true, lydiaOrderRef: true },
    });
    if (row.balanceRequestedAt) {
      if ((await this.settlePreviousBalanceRequest(row, form, business)) === 'paid') {
        this.logger.log(
          `[Forms] payBalance ${submissionId}: the previous request was paid - no new request`
        );
        return { submissionId, alreadyPaid: true };
      }
    }
    await this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
      await this.assertAssociationLiveUnderLock(manager, form, 'submit');
      await lockFormSeats(manager, form.id);
      const locked = await manager.findOne(Submission, {
        where: { id: submissionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      // The row the settle was about, unchanged: another press or a callback moved it otherwise.
      const changed =
        locked.paymentRequestId !== row.paymentRequestId ||
        locked.stripeSessionId !== row.stripeSessionId ||
        !!locked.cashSwitchClaimId;
      if (!balanceAskable(locked) || changed) {
        throw this.resumeRefused(submissionId, locked.paymentStatus, PAYMENT_IN_PROGRESS);
      }
      // A refund of one of the answer's payments is pending: it settles the balance request first and
      // then frees the seat, so a request issued now would be paid onto an answer holding nothing. The
      // refund's claim locked this row before writing its pending row (`RefundsService.claim`).
      if (await this.pendingRefundOf(submissionId, manager)) {
        this.logger.log(
          `[Forms] payBalance ${submissionId} refused: a refund of one of its payments is pending`
        );
        throw new ConflictException(formAreaRefusal('FORM_BALANCE_REFUND_PENDING'));
      }
      if (
        locked.balanceRequestedAt &&
        !locked.paymentRequestId &&
        !locked.stripeSessionId &&
        (await this.balanceClaimLive(submissionId, manager))
      ) {
        throw this.resumeRefused(submissionId, locked.paymentStatus, PAYMENT_IN_PROGRESS);
      }
      // The claim, naming NO request until Lydia answers (what a concurrent press refuses on), its hold
      // started on the database clock. The deposit's own order_ref and Business were kept apart when it
      // settled (`markPaid`), so clearing the row's own loses nothing.
      await manager.update(Submission, submissionId, {
        paymentRequestId: null,
        stripeSessionId: null,
        lydiaOrderRef: null,
        lydiaVendorToken: null,
        balanceRequestedAt: () => 'now()',
      });
      this.logger.log(
        `[Forms] payBalance ${submissionId}: balance of ${balanceOf(locked)} cents claimed, a request is issued`
      );
    });
    return this.issueOnlineRequest(form, submissionId, balanceOf(row), {
      issuedFor: 'balance',
      part: 'balance',
      guest: false,
      receiptToken: null,
      userId: callerId,
      payerEmail: input.payerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    });
  }

  /** Whether the balance claim of a row is still within its hold (the database clock, like every hold). */
  private async balanceClaimLive(
    submissionId: string,
    manager: EntityManager = this.submissionRepo.manager
  ): Promise<boolean> {
    const rows: unknown[] = await manager.query(
      `SELECT 1 FROM submissions WHERE id = $1 AND "balanceRequestedAt" > ${PENDING_HOLD_CUTOFF_SQL}`,
      [submissionId]
    );
    return rows.length > 0;
  }

  /**
   * Deletes a submission. Requires form manager access. AN ANSWER WHOSE PAYMENT WAS RECEIVED IS NEVER
   * DELETED (owner, 2026-11-14): it is refunded or cancelled instead, so the money it carries keeps
   * its trace - a typed 409 `FORM_ANSWER_PAID`. The status is tested IN the delete's own WHERE, so a
   * payment confirmed between the read and the delete is refused too, never deleted.
   *
   * A `pending` answer is CANCELLED first, by `cancelSubmission`'s rules (D2): its request is settled
   * at Lydia, so a request left payable cannot land on an answer that no longer exists - a payment
   * nothing would record. Paid meanwhile, it is the 409 above; a request that cannot be settled, or
   * one a retry issued between the cancel and the delete, is `PREVIOUS_PAYMENT_OPEN`.
   */
  async deleteSubmission(
    submissionId: string,
    callerId: string,
    isGlobalAdmin: boolean
  ): Promise<void> {
    const sub = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!sub) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    const form = await this.assertFormManager(sub.formId, callerId, isGlobalAdmin);
    if (form.anonymous) {
      // Under the form's lock, like every release of its waiting answers: a release that writes this
      // answer's group again (`anonymous-answer-batches.ts`) and this delete never interleave. Either
      // the delete ran first and the release no longer sees the answer, or the release ran first, the
      // answer lives on under a new id, and this id is truthfully not found.
      const [gone] = (await this.submissionRepo.manager.transaction('READ COMMITTED', async (m) => {
        await lockFormSeats(m, sub.formId);
        // The paid and pending guard of a named form holds here too, though an anonymous form takes
        // no payment: defence in depth, so a row that ever carried money is never deleted.
        return m.query(
          `DELETE FROM submissions WHERE id = $1 AND "paymentStatus" <> ALL($2::text[]) RETURNING id`,
          [submissionId, [...PAID_SUBMISSION_STATUSES, 'pending']]
        );
      })) as [unknown[], number];
      if (gone.length === 0) {
        this.logger.log(
          `[Forms] Submission ${submissionId} not deleted by ${callerId}: no longer under this id ` +
            '(rewritten by a release, or deleted meanwhile)'
        );
        throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      }
      this.logger.log(`[Forms] Submission ${submissionId} deleted by ${callerId}`);
      return;
    }
    if (sub.paymentStatus === 'pending') {
      // Settles the request at Lydia and moves the row to `cancelled`, or marks it paid.
      await this.cancelSubmission(submissionId, callerId, isGlobalAdmin);
    }
    // A row naming no request but holding an order_ref is READ at Lydia before it is deleted: the
    // order_ref goes with the row, and with it the only way to find a payment made on it. Found
    // paid it is recorded and the delete refused as a paid answer; open or unreadable, refused.
    const held = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: {
        id: true,
        formId: true,
        paymentRequestId: true,
        stripeSessionId: true,
        lydiaOrderRef: true,
        lydiaVendorToken: true,
      },
    });
    if (
      held &&
      !held.paymentRequestId &&
      !held.stripeSessionId &&
      held.lydiaOrderRef &&
      held.lydiaVendorToken
    ) {
      const read = await this.readByOrderRef(
        submissionId,
        held.lydiaOrderRef,
        held.lydiaVendorToken,
        'manager delete'
      );
      if (read === 'paid') {
        throw new ConflictException({
          statusCode: 409,
          code: FORM_ANSWER_PAID,
          message: 'This answer was paid: refund or cancel it instead of deleting it.',
        });
      }
      if (read !== 'free') {
        // Within the hold the request is a payment IN PROGRESS; past it, one that cannot be verified.
        // The cause of an unreadable read is logged ONCE here (`readByOrderRef` no longer logs it).
        const withinHold =
          (await this.submissionRepo.count({
            where: livePendingWhere(held.formId, { id: submissionId }),
          })) > 0;
        if (read.unreadableCause !== undefined) {
          this.logger.warn(
            `${ISSUE_UNKNOWN_UNREADABLE_TAG} submission ${submissionId}: the read of its request failed ` +
              `(${read.unreadableCause}) - the delete is refused`
          );
        }
        if (withinHold) {
          throw this.previousPaymentOpen(
            submissionId,
            `its unnamed request ${read.unreadableCause !== undefined ? 'could not be read' : 'is not settled'} at Lydia`
          );
        }
        throw new ConflictException({
          statusCode: 409,
          code: PREVIOUS_PAYMENT_UNVERIFIED,
          message: 'A previous payment of this answer could not be verified with Lydia.',
        });
      }
    }
    // Under the form's seat lock, and the first in line promoted into the seat it frees IN THE SAME
    // TRANSACTION: a failed promotion keeps the answer (a deleted WAITING answer frees no seat, and
    // promotes nobody). A DELETE answers `[rows, rowCount]` through TypeORM's postgres driver, never
    // the rows alone: read as the rows, the result always had length 2, and a refused delete read as
    // a deletion.
    const { deleted, promoted } = await this.submissionRepo.manager.transaction(
      'READ COMMITTED',
      async (m) => {
        await lockFormSeats(m, sub.formId);
        const [rows] = (await m.query(
          `DELETE FROM submissions WHERE id = $1 AND "paymentStatus" <> ALL($2::text[]) RETURNING id`,
          [submissionId, [...PAID_SUBMISSION_STATUSES, 'pending']]
        )) as [unknown[], number];
        return {
          deleted: rows,
          promoted:
            rows.length > 0
              ? await promoteFromWaitlist(
                  m,
                  sub.formId,
                  'manager-delete',
                  this.logger,
                  this.onlineCollects
                )
              : [],
        };
      }
    );
    if (deleted.length === 0) {
      const now = await this.submissionRepo.findOne({
        where: { id: submissionId },
        select: { id: true, paymentStatus: true },
      });
      if (!now) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      if (now.paymentStatus === 'pending') {
        throw this.previousPaymentOpen(
          submissionId,
          'a manager deletes it while a request is live'
        );
      }
      this.logger.warn(
        `[Forms] Submission ${submissionId} NOT deleted by ${callerId}: its payment was received ` +
          `(${now.paymentStatus}) - refund or cancel it instead`
      );
      throw new ConflictException({
        statusCode: 409,
        code: FORM_ANSWER_PAID,
        message: 'This answer was paid: refund or cancel it instead of deleting it.',
      });
    }
    this.logger.log(`[Forms] Submission ${submissionId} deleted by ${callerId}`);
    await this.tellPromoted(promoted);
  }

  /**
   * Loads a submission by ID with its payment status, for its submitter or a manager. It used to
   * answer `paymentAccountId` too - the Business's Lydia `vendor_token`, which no client read and
   * which lets anyone cancel that Business's payment requests (`submission.projection.ts`).
   */
  async getSubmissionById(submissionId: string) {
    const submission = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!submission) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    return this.submitterAnswer(submission);
  }

  /** What a submitter is answered about a row already read (`toSubmitterView`, plus the currency). */
  private async submitterAnswer(submission: Submission) {
    const form = await this.formRepo.findOne({ where: { id: submission.formId } });
    const { id, formId, totalPaid, paymentStatus } = toSubmitterView(submission);
    // A payment over capacity by a member on the form's waiting list keeps their place, and their
    // turn converts this answer with nothing more charged (`payerWaitsInLine`): the page says so
    // instead of "ask for a refund". A guest never waits, and its receipt view drops the field.
    const waitlisted =
      paymentStatus === 'paid_over_capacity' && (await this.payerWaitsInLine(submission));
    return {
      id,
      formId,
      totalPaid,
      currency: form?.currency ?? 'eur',
      paymentStatus,
      ...(waitlisted ? { waitlisted: true as const } : {}),
    };
  }

  /**
   * Records that a submission has been paid, and grants everything that payment buys.
   *
   * THE CALLER IS THE AUTHORISATION, WHICH IS WHY THIS TAKES NO CALLER. No route reaches it: it
   * runs only once Lydia itself, asked server to server about the row's OWN request, answered paid
   * (`settleFromProvider`, from the payer's return or a verified callback; `settleOpenRequest`, from
   * a retry) - so by the time this runs, the payment is a fact established somewhere that cannot be
   * spoofed by a client. It used to accept `callerId`/`isGlobalAdmin` and
   * run `assertSubmissionAccess` only `if (callerId)`: a check that quietly did not happen when the
   * argument was absent, behind a public route the SUBMITTER could reach. Both are gone.
   *
   * A LATE PAYMENT IS DECIDED FROM THE ROW, under the form's seat lock (PP4,
   * `public-paid-forms-chantier.md`). A row still holding its seat becomes `paid`. A row that holds
   * none - `expired`, `cancelled`, or `pending` past the hold before the job reached it - becomes
   * `paid` if the form still has room, else `paid_over_capacity`: the money landed, the seat did
   * not, and the organiser refunds it outside the application. Two late payments queue on the lock,
   * so they cannot both take the last seat.
   *
   * A SECOND CALL ON A SETTLED ROW IS A REPLAY: the status does not move. The Lydia callback and
   * the payer's return (`confirmPayment`, while the row is still `pending`) can both land here for
   * one payment, in either order, and Lydia may repeat a callback. Before 2026-10-15 each call
   * re-granted and wrote ANOTHER purchase record; now the effects run from durable flags
   * (`fulfilPayment`), so a replay only finishes what is missing.
   *
   * THE REQUEST ID NEVER DECIDES THE STATUS, BUT A FOREIGN ONE IS ACCUSED. The two callers carry two
   * DIFFERENT ids for one payment - the callback's numeric `request_id`, `confirmPayment`'s
   * `request_uuid` - and the row stores both (`paymentRequestId`, `stripeSessionId`), so a replay
   * naming neither is a second request paid for one answer: logged at ERROR, status unchanged (the
   * money already landed; refusing would only hide it). The id that settled the row is kept in
   * `paymentSettledBy`.
   *
   * ONE ANSWER PER PERSON: on a single-answer form, a late payment whose payer already has another
   * row holding a seat or paid lands `paid_over_capacity`, logged at ERROR.
   *
   * `onlyIfRowNames` (the payer's return, `confirmPayment`): the request was read paid OUTSIDE
   * this lock, so the row must still name that very uuid once locked. If a retry replaced it in
   * between, the retry's own settle already read that request and decided it - nothing is written.
   */
  async markPaid(submissionId: string, sessionId?: string, onlyIfRowNames = false) {
    const found = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!found) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));

    const outcome = await this.submissionRepo.manager.transaction(
      'READ COMMITTED',
      async (manager) => {
        await lockFormSeats(manager, found.formId);
        const submission = await manager.findOne(Submission, {
          where: { id: submissionId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!submission) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
        if (onlyIfRowNames && submission.stripeSessionId !== sessionId) {
          return { submission, status: submission.paymentStatus, replay: true, stale: true };
        }
        if (SETTLED_PAYMENT_STATUSES.has(submission.paymentStatus)) {
          if (
            submission.paymentStatus !== 'paid' &&
            phaseOf(submission) === 'balance-asked' &&
            sessionId !== undefined
          ) {
            // The balance's request was paid on an answer that left `paid_deposit` while it was open
            // (a refund of the deposit, `RefundsService`, settles that request first: reaching this is
            // a request issued in the window after that settle). Nothing records the money, so it is
            // said here, at ERROR, for the refund it is owed.
            this.logger.error(
              `[Forms] markPaid on submission ${submissionId}: the BALANCE request ${sessionId} was PAID but the answer is ` +
                `${submission.paymentStatus} - recorded as a payment on the answer so it can be refunded, ${balanceOf(submission)} cents are owed back`
            );
            // Recorded as the balance it is (`balancePaidAt`, then the replay's `fulfilPayment` writes its
            // purchase record): the association refunds it from the purchases list, and the row leaves the
            // reconciliation scan. The status stays `refunded`: the seat was freed and is not given back.
            await manager.update(Submission, submissionId, { balancePaidAt: () => 'now()' });
            submission.balancePaidAt = new Date();
          }
          return { submission, status: submission.paymentStatus, replay: true };
        }
        // WHICH PAYMENT THIS SETTLES, from the row alone (`form-instalments.ts`): the deposit while it
        // is unpaid, the balance once its request was issued. A `paid_deposit` row whose balance was
        // never asked is the deposit's OWN confirmation arriving again: a replay, nothing recorded twice.
        const phase = phaseOf(submission);
        if (phase === 'balance-not-asked' && submission.paymentStatus === 'paid_deposit') {
          return { submission, status: submission.paymentStatus, replay: true };
        }
        if (phase === 'balance-asked' && submission.paymentStatus !== 'paid_deposit') {
          // The balance's request read paid on an answer that is not holding its deposit any more
          // (refunded, released): the money landed on nothing. Said at ERROR, the refund is owed.
          this.logger.error(
            `[Forms] markPaid on submission ${submissionId}: the BALANCE request was paid but the answer is ` +
              `${submission.paymentStatus} - recorded on the row, a refund of the balance is owed`
          );
        }
        const holdsSeat =
          (await manager.count(Submission, {
            where: seatHoldingWhere(submission.formId, { id: submissionId }),
          })) > 0;
        let status: string = 'paid';
        if (!holdsSeat) {
          const form = await manager.findOne(Form, {
            where: { id: submission.formId },
            select: { id: true, maxSubmissions: true, allowMultipleSubmissions: true, items: true },
          });
          const taken = form?.maxSubmissions
            ? ((await manager.sum(Submission, 'seats', seatHoldingWhere(submission.formId))) ?? 0)
            : 0;
          if (
            form?.maxSubmissions &&
            !seatsFit(taken, Number(submission.seats), form.maxSubmissions)
          )
            status = 'paid_over_capacity';
          // A late payment whose limited option was filled meanwhile takes no place of it: the
          // money landed, the place did not (`option-quota.ts`), the same outcome as a full form.
          if (status === 'paid' && form && hasOptionQuota(form.items)) {
            const full = await optionsOverbookedByRow(
              manager,
              submission.formId,
              form.items ?? [],
              submission,
              'late-payment'
            );
            if (full.length > 0) {
              status = 'paid_over_capacity';
              this.logger.error(
                `[Forms] Late payment on submission ${submissionId} (form ${submission.formId}, ` +
                  `${submission.totalPaid} cents): option ${full[0].optionId} of question ` +
                  `${full[0].itemId} is full (quota ${full[0].quota}) - paid over capacity, refund owed`
              );
            }
          }
          // ONE answer per person: a late payment on an old row, when the same person already has
          // another row holding a seat or paid (a new answer written after this one's hold), is a
          // second payment for one answer - never a silent second `paid`.
          const other =
            form && !form.allowMultipleSubmissions && submission.userId
              ? await manager.findOne(Submission, {
                  where: [
                    ...seatHoldingWhere(submission.formId, { userId: submission.userId }),
                    {
                      formId: submission.formId,
                      userId: submission.userId,
                      paymentStatus: 'paid_over_capacity',
                    },
                  ],
                  select: { id: true, paymentStatus: true },
                })
              : null;
          if (other && other.id !== submissionId) {
            status = 'paid_over_capacity';
            this.logger.error(
              `[Forms] Late payment on submission ${submissionId} (form ${submission.formId}, ` +
                `${submission.totalPaid} cents): the same person already has submission ${other.id} ` +
                `(${other.paymentStatus}) on this one-answer form - TWO PAYMENTS for one answer, refund owed`
            );
          }
          this.logger.log(
            `[Forms] Late payment on submission ${submissionId} (was ${submission.paymentStatus}): ` +
              `${taken}/${form?.maxSubmissions ?? 'unlimited'} seats taken -> ${status}`
          );
        }
        if (submission.paymentMethod !== null) {
          // Lydia read the row's OWN request paid, so this IS an online payment, whatever the row
          // waited for: an answer switched to cash (`switchToCash`) whose former request was paid
          // after all. It is paid online, and its cash hold ends with the `pending_cash` it leaves -
          // a manager can no longer validate it, nor the hourly job expire it. Expected never (the
          // switch cancelled that request at Lydia first): accused, since cash may ALSO have been
          // handed over to the association meanwhile.
          this.logger.error(
            `[Forms] markPaid on submission ${submissionId} (${submission.paymentStatus}, ` +
              `${submission.paymentMethod}): its online request was paid after a switch to cash - ` +
              `recorded as an online payment, the cash hold ends; if cash was also handed over, a refund is owed`
          );
          submission.paymentMethod = null;
        }
        // The deposit of a plan holds the seat with the balance unpaid; the balance completes it.
        const landed = statusForLandedPayment(
          phase,
          status === 'paid_over_capacity' ? 'paid_over_capacity' : 'paid'
        );
        if (phase === 'deposit') {
          submission.depositPaidAt = new Date();
          // The row's own request is replaced by the balance's: the deposit's order_ref and Business
          // are kept apart now, in this transaction, for its refund and its purchase record.
          await manager.query(
            `UPDATE submissions SET "depositOrderRef" = "lydiaOrderRef", "depositVendorToken" = "lydiaVendorToken",
                "depositRequestId" = "paymentRequestId" WHERE id = $1`,
            [submissionId]
          );
          this.logger.log(
            `[Forms] markPaid ${submissionId}: DEPOSIT of ${submission.depositCents} cents landed -> ${landed}, balance ${balanceOf(submission)} cents to come`
          );
        } else if (phase === 'balance-asked') {
          submission.balancePaidAt = new Date();
          this.logger.log(
            `[Forms] markPaid ${submissionId}: BALANCE of ${balanceOf(submission)} cents landed -> ${landed}`
          );
        }
        status = landed;
        submission.paymentStatus = status;
        // A switch to cash's claim ends with the payment it found (a crash between its settle and
        // its release would otherwise leave one on a paid row).
        submission.cashSwitchClaimId = null;
        // The id that settled the row, in its own column: `stripeSessionId` keeps naming the
        // request (`request_uuid`) and is no longer overwritten with whichever id arrived first.
        submission.paymentSettledBy = sessionId ?? null;
        await manager.save(submission);
        // NO ONE IS BOTH REGISTERED AND IN LINE (`waitlist.ts`): a late payment that GAVE a seat
        // (`paid`) on an old answer of a person who has since joined the form's waiting list takes
        // that person off it, under the seat lock held, so they are never promoted into a second
        // registration they would pay for twice. One that landed `paid_over_capacity` gave no seat,
        // so the person KEEPS their place in line (decision of 2026-11-23, forms.md): when their
        // turn comes, the promotion converts this paid answer to `paid` instead of opening a second
        // one (`planPromotion`), and the refund is owed only if they are never promoted.
        if (submission.userId && (status === 'paid' || status === 'paid_deposit')) {
          const [left] = (await manager.query(
            `DELETE FROM submissions WHERE "formId" = $1 AND "userId" = $2 AND "paymentStatus" = $3
                AND id <> $4 RETURNING id`,
            [submission.formId, submission.userId, WAITING, submissionId]
          )) as [Array<{ id: string }>, number];
          if (left.length > 0) {
            this.logger.warn(
              `[WAITLIST] late payment on ${submissionId.slice(0, 8)} (${status}): the same person's ` +
                `waiting answer ${left.map((r) => r.id.slice(0, 8)).join(', ')} leaves the line`
            );
          }
        }
        return { submission, status, replay: false };
      }
    );
    const { submission } = outcome;

    if ('stale' in outcome) {
      this.logger.warn(
        `[Forms] markPaid on submission ${submissionId}: request ${sessionId} was read paid, but the ` +
          `row now names ${submission.stripeSessionId ?? 'no request'} - a retry replaced it and settled it; nothing written`
      );
      return { ok: false };
    }

    if (outcome.replay) {
      // The row now names its request by BOTH ids (`paymentRequestId`, the numeric one callbacks
      // carry; `stripeSessionId`, the uuid), so a confirmation naming NEITHER is a second request
      // paid for one answer. A row written before migration 084 names only the uuid, so the
      // numeric id of its own callback cannot be told apart and is not accused.
      const known = [submission.paymentRequestId, submission.stripeSessionId];
      if (sessionId && submission.paymentRequestId && !known.includes(sessionId)) {
        this.logger.error(
          `[Forms] markPaid on submission ${submissionId}, already ${outcome.status} by ` +
            `${submission.paymentSettledBy ?? 'unknown'}, names ANOTHER request ${sessionId} ` +
            `(the row's are ${known.join(' / ')}): TWO PAYMENTS for one answer, refund owed`
        );
      } else {
        this.logger.debug(
          `[Forms] markPaid replay on submission ${submissionId}, already ${outcome.status}`
        );
      }
    } else if (outcome.status === 'paid_over_capacity') {
      // The money is the payer's until the organiser refunds it: no cotisation is granted for a
      // seat that was not given. The purchase record below is still written - it is the payer's
      // trace that they paid. A payer in line keeps their place: their turn converts this answer.
      const inLine = await this.payerWaitsInLine(submission);
      this.logger.warn(
        `[Forms] Payment on submission ${submissionId} landed OVER CAPACITY ` +
          `(form ${submission.formId}, ${submission.totalPaid} cents): ` +
          (inLine
            ? 'the payer is on the waiting list - their place is kept, and a refund is owed only if they are never promoted'
            : 'the organiser owes a refund')
      );
    }

    // Run on a replay too: each effect is flagged on the row, so this finishes only what a previous
    // call left undone (a failed grant, a crash after the commit) and repeats nothing.
    await this.fulfilPayment(
      submission,
      outcome.status === 'paid' || outcome.status === 'paid_deposit',
      {
        grantedBy: 'system',
        paymentMethod: 'online',
        metadata: { submissionId, sessionId: sessionId ?? null },
      }
    );
    return { ok: true };
  }

  /**
   * Marks a pending submission as cancelled.
   * The submitter may cancel their own pending submission; form managers may cancel any.
   * Never touches paid submissions.
   */
  async cancelSubmission(submissionId: string, callerId: string, isGlobalAdmin: boolean) {
    const submission = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!submission) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    if (submission.userId !== callerId) {
      await this.assertFormManager(submission.formId, callerId, isGlobalAdmin);
    }
    // A promoted answer owing its first payment (`waitlist.ts`) names no request: nothing to settle
    // at Lydia. Withdrawn by its member (resumable later, like their own cancel) or cancelled by a
    // manager; either frees the seat, and the next in line is promoted (`moveLockedSubmission`).
    if (submission.paymentStatus === PAYMENT_DUE) {
      const origin: PaymentCancelOrigin = submission.userId === callerId ? 'member' : 'manager';
      const outcome = await this.moveLockedSubmission(submissionId, PAYMENT_DUE, 'cancelled', {
        cancelledBy: origin,
      });
      if (outcome === 'missing')
        throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      if (typeof outcome === 'object') {
        this.logger.log(`[Forms] Submission ${submissionId} (payment due) cancelled by ${origin}`);
      }
      return { ok: true };
    }
    // An online answer's request is settled first, by the same rules as a retry (D2): cancelling
    // the row while its request stays payable is how a payment lands on a cancelled answer.
    if (submission.paymentStatus === 'pending') {
      if (submission.paymentRequestId || submission.stripeSessionId) {
        const form = await this.formRepo.findOne({ where: { id: submission.formId } });
        if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
        if ((await this.settleOpenRequest(submission, form)) === 'paid') {
          return { ok: false, alreadyPaid: true };
        }
      } else if (
        (await this.submissionRepo.count({
          where: livePendingWhere(submission.formId, { id: submissionId }),
        })) > 0
      ) {
        throw this.previousPaymentOpen(submissionId, 'its request is being issued');
      }
    }
    // Only while the row still names the request just settled: a retry may have issued another.
    // The submitter's own cancel may be resumed; a manager's is a decision, never offered back.
    return this.applyPendingCancel(
      submissionId,
      submission.userId === callerId ? 'member' : 'manager',
      (s) =>
        s.paymentRequestId === submission.paymentRequestId &&
        s.stripeSessionId === submission.stripeSessionId
    );
  }

  /**
   * Asks the provider whether an online answer was paid, from the request the ROW names, and
   * records the payment if so - the payer's return page calls it (`confirm-payment`), so a
   * payment whose confirm callback never arrived is still confirmed while the payer is looking.
   *
   * Asked of a `pending` row AND of an `expired` or `cancelled` one that names a request: a
   * payment made at the end of the hold whose callback is lost leaves the row `expired` with no
   * seat, and `markPaid` already decides a late payment from the row (`paid` while the form has
   * room, else `paid_over_capacity`). The row is re-checked under its lock to still name the uuid
   * that was read (`markPaid`'s `onlyIfRowNames`).
   *
   * It is the only confirmation besides the callback. `verify-session` used to be the other one
   * and never worked: it took the submission from the `order_ref` Lydia's `request/state` was
   * supposed to echo, and no variant of that call echoes it (sandbox, 2026-10-15, payments.md).
   * Here nothing comes from the client but the submission id the caller is allowed to read: the
   * request is the row's own uuid and the answer is Lydia's, read server to server.
   *
   * `declined` (the payer refused: Lydia sends no callback for it) and `cancelled-or-expired`
   * RELEASE a `pending` row (`releaseSettledRefusedRow`): nothing is payable any more, and the
   * payer would otherwise read "pending" with no way to retry until the hold ends. `open` and
   * `unknown` leave the row as it is (the callback, the next read or the expiry job decides), and
   * a failed read is logged at WARN and answered with the row unchanged. Nothing here charges.
   *
   * Answers the submission plus `requestState`, the typed state read on this call (absent when
   * none was), so the page can say "declined, you can try again" from a fact.
   */
  async confirmPayment(submissionId: string) {
    const submission = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!submission) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    const sessionId = this.lydiaRequestToRead(submission, 'confirmPayment');
    let requestState: RequestState | undefined;
    if (sessionId) {
      const form = await this.formRepo.findOne({ where: { id: submission.formId } });
      // Read with the Business that issued the request (see `requestAccountOf`).
      const connectAccountId = form?.associationId
        ? await requestAccountOf(this.submissionRepo, submissionId, 'confirmPayment')
        : null;
      if (!connectAccountId) {
        this.logger.warn(
          `[Forms] confirmPayment ${submissionId}: no issuing Business to read request ${sessionId} with`
        );
      } else {
        const outcome = await this.settleFromProvider(
          submissionId,
          sessionId,
          connectAccountId,
          'confirmPayment'
        );
        if (outcome !== 'stale' && outcome !== 'unreadable') {
          requestState = outcome;
          if (SETTLED_REFUSED_REQUEST_STATES.has(outcome)) {
            // Declined by the payer (Lydia sends NO callback for it) or cancelled / expired: the
            // request can never be paid, so the answer stops waiting on it NOW and the payer may
            // retry, instead of reading "pending" until the hold ends. Only while the row still
            // names THIS request: a retry that replaced it is waiting on another one.
            await this.releaseSettledRefusedRow(submissionId, sessionId, outcome);
          }
        }
      }
    }
    // `requestState` only when it was read on THIS call AND is still about the row's request: the
    // page decides "declined, try again" from it. A retry that replaced the request between the
    // read and now (another tab, the success page polling while the payer retries) makes the state
    // read a stale one - answering it would offer a retry that cancels the request being paid.
    // The row is read ONCE here, and both the check and the answer come from that read.
    const current = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!current) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    if (requestState !== undefined && current.stripeSessionId !== sessionId) {
      this.logger.log(
        `[Forms] confirmPayment ${submissionId}: request ${sessionId} read ${requestState}, but the row now names another request - state not answered`
      );
      requestState = undefined;
    }
    return { ...(await this.submitterAnswer(current)), requestState };
  }

  /**
   * THE GUEST RETURN PAGE'S ONE CALL (WP-P2): the answer a receipt proves, confirmed exactly as a
   * member's return confirms it (`confirmPayment`: Lydia read server to server about the row's OWN
   * request), and answered as a `GuestReceiptView` - an allowlist that carries no id.
   *
   * THE RECEIPT IS THE ONLY KEY. The row is found by the receipt's HASH and by nothing else. A
   * malformed receipt, an unknown one, a submission id, or a stored hash handed back as a receipt
   * all answer the same 404 (`GUEST_RECEIPT_NOT_FOUND`): nothing tells a guess that reached a row
   * from one that did not. A receipt replayed after settlement only reads - `confirmPayment` asks
   * the provider nothing about a settled row, and `markPaid` repeats nothing - and nothing the
   * return URL carries besides the receipt is read at all: only Lydia's answer marks a row paid.
   */
  async confirmGuestReceipt(token: unknown): Promise<GuestReceiptView> {
    const row = isGuestReceiptShape(token)
      ? await this.submissionRepo.findOne({
          where: { guestReceiptHash: hashGuestReceipt(token) },
          select: { id: true },
        })
      : null;
    if (!row) {
      // A real guest's receipt never expires, so this is a mistyped link, a deleted answer or a
      // guess. Nothing of the receipt is logged: it is the credential.
      this.logger.warn('[Forms] guest receipt refused: it matches no answer');
      throw new NotFoundException(
        formAreaRefusal('FORM_GUEST_RECEIPT_NOT_FOUND', GUEST_RECEIPT_NOT_FOUND)
      );
    }
    const view = toGuestReceiptView(await this.confirmPayment(row.id));
    const cashSwitchOffered = await this.guestCashSwitchOffered(row.id);
    this.logger.log(
      `[Forms] guest receipt read: submission ${row.id} is ${view.paymentStatus}` +
        (view.requestState ? ` (provider ${view.requestState})` : '') +
        (cashSwitchOffered ? ', in person offered' : '')
    );
    return cashSwitchOffered ? { ...view, cashSwitchOffered: true } : view;
  }

  /**
   * Whether the guest receipt page offers "Payer en direct" for this answer, by the switch's own
   * rules read from the row as it is AFTER the confirmation above: a public form that takes cash
   * with a deadline, open, not anonymous, the row switchable (`cashSwitchRowRefusal`) and its answer
   * still priced at what it was charged. Capacity and the visitor's ceiling are the route's to judge
   * (they depend on the moment and on the address): a refusal there is worded from its code.
   */
  private async guestCashSwitchOffered(submissionId: string): Promise<boolean> {
    const row = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!row || row.userId || row.paymentStatus === 'pending_cash') return false;
    const form = await this.formRepo.findOne({ where: respondentFormWhere(row.formId) });
    if (
      !form ||
      !form.isPublic ||
      form.anonymous ||
      !acceptsCash(form) ||
      form.cashPaymentExpiryDays == null ||
      !isFormOpen(form)
    ) {
      return false;
    }
    const business = await this.submissionRepo.findOne({
      where: { id: submissionId },
      select: { id: true, lydiaVendorToken: true, lydiaOrderRef: true },
    });
    const settleable = oldRequestSettleable(
      {
        ...row,
        lydiaVendorToken: business?.lydiaVendorToken ?? null,
        lydiaOrderRef: business?.lydiaOrderRef ?? null,
      },
      !!form.associationId
    );
    if (cashSwitchRowRefusal(row, settleable)) return false;
    // A row naming no request but holding an order_ref is offered once it is PAST ITS HOLD, and Lydia
    // is not asked here: the receipt page POLLS this method, so a read would repeat on every poll.
    // The switch route reads the order_ref once (`switchToCash`): dead, it is dropped and the switch
    // goes on; open or unknown, it refuses. A row still being issued is not offered.
    if (
      !row.paymentRequestId &&
      !row.stripeSessionId &&
      business?.lydiaOrderRef &&
      row.paymentStatus === 'pending' &&
      (await this.submissionRepo.count({
        where: livePendingWhere(form.id, { id: submissionId }),
      })) > 0
    ) {
      return false;
    }
    try {
      await this.assertResumeQuote(form, row, undefined, 'check');
    } catch (err: unknown) {
      if (!(err instanceof HttpException) || err.getStatus() >= 500) throw err;
      this.logger.debug(`[Forms] guest receipt ${submissionId}: in person not offered (price)`);
      return false;
    }
    return true;
  }

  /**
   * Moves a `pending` row whose request the provider reports declined or cancelled / expired to
   * `cancelled`, under the row lock and only while the row still names that request (`sessionId`).
   * A row that already left `pending` (expired by the job, cancelled by a callback) is left as is.
   * Also the release of the reconciliation sweep (`lydia-reconciliation.ts`), on a verified read.
   */
  async releaseSettledRefusedRow(
    submissionId: string,
    sessionId: string,
    state: RequestState,
    by = 'confirmPayment'
  ): Promise<boolean> {
    const outcome = await this.moveLockedSubmission(submissionId, 'pending', 'cancelled', {
      named: (s) => s.stripeSessionId === sessionId,
      cancelledBy: 'provider',
    });
    if (typeof outcome === 'object') {
      this.logger.log(
        `[Forms] ${by} ${submissionId}: request ${sessionId} is ${state} at the provider - answer released, the payer may retry`
      );
      return true;
    }
    this.logger.log(
      `[Forms] ${by} ${submissionId}: request ${sessionId} is ${state}, row left as is (${outcome})`
    );
    return false;
  }

  /**
   * A Lydia confirm callback, VERIFIED by core-service with the Business key of `vendorToken`, used
   * as a TRIGGER and nothing more: the row settles from its OWN stored request uuid, read at Lydia
   * with that Business (`settleFromProvider`, the very read the payer's return makes). Nothing the
   * callback carries - amount, request id - decides the status.
   *
   * CROSS-ASSOCIATION CHECK FIRST: the row's payee account (its form's association, or that
   * association's approved parent) must be `vendorToken`. Without it, an authentic callback of
   * association A's request naming a submission of association B in its `order_ref` would settle
   * B's row - A's key is genuine, the row is not A's. Refused rows are logged at ERROR: they are
   * either a forged `order_ref` signed by a real Business, or a delegation that moved mid-payment.
   *
   * Answers `{ outcome }` for core-service's log: the state read, or why nothing was read.
   */
  async confirmPaymentFromCallback(
    submissionId: string,
    callback: { vendorToken: string; requestId?: string }
  ): Promise<{ outcome: string }> {
    const submission = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!submission) throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    if (!(await this.isCallbackPayee(submission, callback.vendorToken, 'confirm'))) {
      return { outcome: 'other-account' };
    }
    if (callback.requestId && submission.depositRequestId === callback.requestId) {
      // Lydia repeating the DEPOSIT's callback after the balance request replaced the row's own ids:
      // the deposit already landed (its id was copied when it settled), nothing to read or accuse.
      this.logger.debug(
        `[Forms] confirm callback for submission ${submissionId}: the DEPOSIT's own request ${callback.requestId} again - a replay`
      );
      return { outcome: 'deposit-request-replay' };
    }
    if (
      callback.requestId &&
      submission.paymentRequestId &&
      submission.paymentRequestId !== callback.requestId
    ) {
      // Expected never: a retry cancels the old request before issuing the next, and settles it
      // first if it was paid (`settleOpenRequest`). A confirm for a request the row no longer names
      // is a payment nothing will record - ERROR, so the refund is not owed in silence.
      this.logger.error(
        `[Forms] confirm callback for submission ${submissionId} names request ${callback.requestId}, ` +
          `the row's is ${submission.paymentRequestId}: if Lydia took that payment, a refund is owed - reading the row's own request`
      );
    }
    if (
      submission.paymentMethod === 'cash' &&
      SETTLED_PAYMENT_STATUSES.has(submission.paymentStatus) &&
      (submission.paymentRequestId || submission.stripeSessionId)
    ) {
      // An answer switched to cash (`switchToCash`) and already settled in cash still names the
      // online request it left, which was settled dead at Lydia before the switch. A confirmation
      // of it is expected never; if Lydia took that payment, the answer was paid twice.
      this.logger.error(
        `[Forms] confirm callback for submission ${submissionId}, switched to cash and already ` +
          `${submission.paymentStatus} in cash, about its former online request: if Lydia took ` +
          `that payment, TWO PAYMENTS for one answer, refund owed`
      );
    }
    // `pending_cash` included: a switched answer's former request, if Lydia ever reads it paid, is
    // recorded as the online payment it is (`CALLBACK_CONFIRMABLE_PAYMENT_STATUSES`).
    const sessionId = this.lydiaRequestToRead(
      submission,
      'confirm callback',
      CALLBACK_CONFIRMABLE_PAYMENT_STATUSES
    );
    if (!sessionId) {
      // A row naming NO request may still hold one at Lydia: its order_ref was recorded before the
      // call (`intend`). The callback is the trigger that finds a payment nobody would otherwise
      // read, the member never resuming.
      const ref = await this.unnamedOrderRefOf(submission, CALLBACK_CONFIRMABLE_PAYMENT_STATUSES);
      if (ref) {
        const read = await this.readByOrderRef(
          submissionId,
          ref,
          callback.vendorToken,
          'confirm callback'
        );
        if (typeof read !== 'string' && read.unreadableCause !== undefined) {
          this.logger.warn(
            `[Forms] confirm callback ${submissionId}: the read of ${ref} failed (${read.unreadableCause}) - answered unreadable, Lydia retries`
          );
        }
        return { outcome: typeof read === 'string' ? `by-order-ref:${read}` : read.reason };
      }
      return { outcome: `nothing-to-read (${submission.paymentStatus})` };
    }
    return {
      outcome: await this.settleFromProvider(
        submissionId,
        sessionId,
        callback.vendorToken,
        'confirm callback'
      ),
    };
  }

  /**
   * Whether `vendorToken` - the Business whose key verified a callback - is the one this row's
   * request was ISSUED to (`requestAccountOf`), so the money is there whatever the form's payee is
   * now (a list's delegation revoked or moved meanwhile, owner review of #2967). Logs the refusal
   * at ERROR (see `confirmPaymentFromCallback`).
   */
  private async isCallbackPayee(
    submission: Submission,
    vendorToken: string,
    what: string
  ): Promise<boolean> {
    const issuer = await requestAccountOf(this.submissionRepo, submission.id, `${what} callback`);
    if (issuer && issuer === vendorToken) return true;
    this.logger.error(
      `[Forms] ${what} callback for submission ${submission.id} REFUSED: verified for a Business ` +
        `that is not the one its request was issued to (${issuer ? 'another account' : 'the row records none'}) - nothing written`
    );
    return false;
  }

  /**
   * The order_ref of a row naming NO request, when it is in a status the confirmation may settle:
   * recorded before the issuing call (`issueOnlineRequest`'s `intend`) and so the only way to find
   * what that call may have left at Lydia. Null for a row that names a request, or holds none.
   */
  private async unnamedOrderRefOf(
    submission: Submission,
    statuses: ReadonlySet<string>
  ): Promise<string | null> {
    if (
      submission.paymentRequestId ||
      submission.stripeSessionId ||
      !statuses.has(submission.paymentStatus)
    ) {
      return null;
    }
    const held = await this.submissionRepo.findOne({
      where: { id: submission.id },
      select: { id: true, lydiaOrderRef: true },
    });
    return held?.lydiaOrderRef ?? null;
  }

  /**
   * The Lydia `request_uuid` a row's payment can be read with, or null (logged) when there is
   * nothing to ask the provider: a status that cannot become paid, no stored request, or an id
   * that is not a Lydia `request_uuid` (a historic `cs_...` one), which core would refuse with a 400
   * on every poll.
   */
  private lydiaRequestToRead(
    submission: Submission,
    by: string,
    statuses: ReadonlySet<string> = CONFIRMABLE_PAYMENT_STATUSES
  ): string | null {
    const sessionId = submission.stripeSessionId;
    // The BALANCE of a plan is read on the row that holds its seat: `paid_deposit` with a request issued.
    // A `refunded` row with a balance request still open is read as well: its payment, if it landed
    // anyway, is accused at ERROR by `markPaid` instead of passing unread.
    const awaitingBalance =
      (submission.paymentStatus === 'paid_deposit' || submission.paymentStatus === 'refunded') &&
      phaseOf(submission) === 'balance-asked';
    if ((!statuses.has(submission.paymentStatus) && !awaitingBalance) || !sessionId) {
      this.logger.debug(
        `[Forms] ${by} ${submission.id}: ${submission.paymentStatus}, nothing to ask the provider`
      );
      return null;
    }
    if (!LYDIA_REQUEST_UUID_RE.test(sessionId)) {
      this.logger.log(
        `[Forms] ${by} ${submission.id}: ${submission.paymentStatus} row holds a non-Lydia request id, nothing to ask the provider`
      );
      return null;
    }
    return sessionId;
  }

  /**
   * Reads the row's own request at the provider and records it if paid (`markPaid` under the row
   * lock, re-checking the row still names `sessionId`). The ONE settle both confirmations share -
   * the payer's return and the verified callback. Answers the typed state read (`toRequestState`,
   * via `readRequestState`), `stale` when a retry replaced the request meanwhile, or `unreadable`
   * when the read failed (WARN: the payer repeats it, the callback is retried by Lydia or the expiry
   * job decides). What a `declined` or `cancelled-or-expired` state releases is the caller's call.
   */
  private async settleFromProvider(
    submissionId: string,
    sessionId: string,
    connectAccountId: string,
    by: string
  ): Promise<RequestState | 'stale' | 'unreadable'> {
    try {
      const { state, raw } = await this.readRequestState(sessionId, connectAccountId);
      if (state === 'paid') {
        this.logger.log(
          `[Forms] ${by} ${submissionId}: request ${sessionId} is PAID at the provider - recorded`
        );
        const { ok } = await this.markPaid(submissionId, sessionId, true);
        return ok ? 'paid' : 'stale';
      }
      this.logger.debug(
        `[Forms] ${by} ${submissionId}: request ${sessionId} is ${state} (code ${raw})`
      );
      return state;
    } catch (err: unknown) {
      this.logger.warn(
        `[Forms] ${by} ${submissionId}: could not read request ${sessionId}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return 'unreadable';
    }
  }

  /**
   * A Lydia cancel/expire callback, VERIFIED by core-service with the Business key of `vendorToken`,
   * used as a TRIGGER and nothing more - the same rule as `confirmPaymentFromCallback`: the row's
   * OWN request is read at Lydia with that Business (`settleFromProvider`), and only a request Lydia
   * says is `cancelled-or-expired` (state 6, which a cancel and an expiry both leave) or `declined`
   * (state 5) releases the seat (`SETTLED_REFUSED_REQUEST_STATES`). A request
   * Lydia reads `paid` is recorded paid instead; `open`, an unmeasured state or a failed read leaves
   * the row as it is (the expiry job, or Lydia's retry of the callback, decides). So a callback
   * signed by a Business key its payout manager typed cannot cancel a seat Lydia still holds.
   *
   * The report must NAME the request - `requestId` (Lydia's numeric `request_id`, what a callback
   * carries) or `sessionId` (the `request_uuid`) - and is applied only when that is the row's
   * CURRENT request. `submit` reuses a pending row for a new request and cancels the old one first,
   * which makes Lydia call back about the OLD one: applying that would cancel the answer the payer
   * is paying for right now. A row that has no stored id names no request, so no report can match
   * it - it leaves `pending` through the expiry job instead.
   *
   * `vendorToken` is the Business whose key verified the callback: a report about a row whose
   * money goes to another account changes nothing (`isCallbackPayee`).
   *
   * Answers `outcome` for core-service's log; `unreadable` is what core turns into a retryable 503.
   */
  async cancelPendingSubmission(
    submissionId: string,
    request: { requestId?: string; sessionId?: string },
    vendorToken: string
  ): Promise<{ ok: boolean; outcome: string }> {
    if (!request.requestId && !request.sessionId) {
      this.logger.warn(
        `[Forms] cancelPendingSubmission ${submissionId} refused: the report names no request`
      );
      throw new BadRequestException(formAreaRefusal('FORM_CANCEL_REPORT_REQUEST_MISSING'));
    }
    const submission = await this.submissionRepo.findOne({ where: { id: submissionId } });
    if (!submission) {
      this.logger.warn(`[Forms] cancel: submission ${submissionId} not found`);
      return { ok: false, outcome: 'missing' };
    }
    if (!(await this.isCallbackPayee(submission, vendorToken, 'cancel'))) {
      return { ok: false, outcome: 'other-account' };
    }
    const named = (row: Submission) =>
      (!!request.requestId && row.paymentRequestId === request.requestId) ||
      (!!request.sessionId && row.stripeSessionId === request.sessionId);
    if (!named(submission)) {
      // Expected after every reuse: the old request was cancelled on purpose, and Lydia reports it.
      this.logger.log(
        `[Forms] cancel callback for submission ${submissionId} left as is: the reported request ` +
          `is not its current one (${submission.paymentRequestId ?? 'none'})`
      );
      return { ok: true, outcome: 'other-request' };
    }
    const sessionId = this.lydiaRequestToRead(submission, 'cancel callback');
    if (!sessionId) return { ok: true, outcome: `nothing-to-read (${submission.paymentStatus})` };
    const state = await this.settleFromProvider(
      submissionId,
      sessionId,
      vendorToken,
      'cancel callback'
    );
    const settledRefused =
      state !== 'stale' && state !== 'unreadable' && SETTLED_REFUSED_REQUEST_STATES.has(state);
    if (!settledRefused) {
      if (state !== 'paid' && state !== 'stale') {
        this.logger.warn(
          `[Forms] cancel callback for submission ${submissionId}: request ${sessionId} reads ` +
            `${state} at Lydia, neither declined nor cancelled / expired - the seat is kept`
        );
      }
      return { ok: state !== 'unreadable', outcome: state };
    }
    // Under the row lock, the row must still name the very request that was read settled-refused.
    const { ok } = await this.applyPendingCancel(
      submissionId,
      'provider',
      (row) => named(row) && row.stripeSessionId === sessionId
    );
    return { ok, outcome: state };
  }

  /** Moves a `pending` row to `cancelled` (see `moveLockedSubmission`) and logs the outcome. */
  private async applyPendingCancel(
    submissionId: string,
    origin: PaymentCancelOrigin,
    named?: (submission: Submission) => boolean
  ): Promise<{ ok: boolean }> {
    const outcome = await this.moveLockedSubmission(submissionId, 'pending', 'cancelled', {
      named,
      cancelledBy: origin,
    });
    if (outcome === 'claimed' && origin !== 'provider') {
      // A person's cancel during their own switch to cash: the switch is the payment in progress.
      throw new ConflictException({
        statusCode: 409,
        code: PAYMENT_IN_PROGRESS,
        message: 'A payment of this answer is already in progress.',
      });
    }
    if (outcome === 'missing') {
      this.logger.warn(`[Forms] cancel: submission ${submissionId} not found`);
      return { ok: false };
    }
    if (typeof outcome === 'object') {
      this.logger.log(`[Forms] Submission ${submissionId} cancelled by ${origin}`);
    }
    return { ok: true };
  }

  /**
   * Moves ONE submission from `from` to `to` under its row lock, and only if it is still in `from`.
   *
   * The read and the write used to be two statements with nothing between them: a cancel or expiry
   * callback that read `pending` could then overwrite a `paid` that `markPaid` committed in between,
   * and a cash validation could be applied twice. The lock makes the check and the move one step.
   * `named`, when given, is read under the same lock: a row whose current request is not the one
   * reported is left as is.
   *
   * THE FORM'S SEAT LOCK FIRST, then the row (the order `submit`, `markPaid` and an answer edit take):
   * a move to `cancelled` FREES the seat the row held, and the first in line is promoted into it IN
   * THIS TRANSACTION (`promoteFromWaitlist`) - a failed promotion rolls the cancel back with it, so a
   * place is never left free with someone waiting. Those promoted are told after the commit.
   */
  private async moveLockedSubmission(
    submissionId: string,
    from: string,
    to: string,
    {
      formId,
      named,
      cancelledBy,
      holdFromPromotion,
    }: {
      formId?: string;
      named?: (submission: Submission) => boolean;
      /** Who or what cancels, recorded with a move to `cancelled` (`PaymentCancelOrigin`). */
      cancelledBy?: PaymentCancelOrigin;
      /**
       * A move back to `payment_due`: the hold is counted from the PROMOTION again
       * (`paymentRequestedAt = promotedAt`), not from the resume that failed, so it ends at the
       * time it always would have - re-clicking "pay" never keeps a seat longer.
       */
      holdFromPromotion?: boolean;
    } = {}
  ): Promise<{ moved: Submission } | 'missing' | 'not-in-state' | 'other-request' | 'claimed'> {
    // The form the row belongs to, read to take its lock first: a row never changes form.
    const head = await this.submissionRepo.findOne({
      where: formId ? { id: submissionId, formId } : { id: submissionId },
      select: { id: true, formId: true },
    });
    if (!head) return 'missing';
    let promoted: PromotedAnswer[] = [];
    const outcome = await this.submissionRepo.manager.transaction(
      'READ COMMITTED',
      async (manager) => {
        await lockFormSeats(manager, head.formId);
        const submission = await manager.findOne(Submission, {
          where: { id: submissionId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!submission) return 'missing';
        if (submission.paymentStatus !== from) {
          this.logger.debug(
            `[Forms] submission ${submissionId} is ${submission.paymentStatus}, not ${from} - left as is`
          );
          return 'not-in-state';
        }
        if (from === 'pending' && submission.cashSwitchClaimId) {
          // A switch to cash is moving this row (`claimCashSwitch`): its seat is not released under
          // it - the cancel it made at Lydia is what this report is about. The switch decides the
          // row, so this returns BEFORE anything is freed or promoted.
          this.logger.log(
            `[Forms] submission ${submissionId} left ${from}: a switch to cash claims it`
          );
          return 'claimed';
        }
        if (named && !named(submission)) {
          // Expected after every reuse: the old request was cancelled on purpose, and Lydia reports it.
          this.logger.log(
            `[Forms] submission ${submissionId} left ${from}: the reported request is not its current one (${submission.paymentRequestId ?? 'none'})`
          );
          return 'other-request';
        }
        submission.paymentStatus = to;
        if (holdFromPromotion && !submission.promotedAt) {
          throw new Error(`submission ${submissionId} moved to ${to} carries no promotedAt`);
        }
        // The origin is the one that cancelled, `issue-unknown` included: a row that may hide an
        // unnamed request is READ at Lydia by its order_ref before any resume (`resumePayment`), so a
        // cancel Lydia itself proved needs no sticky origin - and a manager's stays a decision.
        if (cancelledBy) submission.paymentCancelOrigin = cancelledBy;
        await manager.save(submission);
        if (holdFromPromotion) {
          // In SQL, on the database's own clock: `paymentRequestedAt` is a `timestamp` and
          // `promotedAt` a `timestamptz`, so a value carried through the service would be shifted
          // by the process's time zone - the cast here is the one `now()` takes on both.
          await manager.query(
            `UPDATE submissions SET "paymentRequestedAt" = "promotedAt" WHERE id = $1`,
            [submissionId]
          );
        }
        if (to === 'cancelled') {
          promoted = await promoteFromWaitlist(
            manager,
            head.formId,
            freeingTrigger(from, cancelledBy),
            this.logger,
            this.onlineCollects
          );
        }
        return { moved: submission } as const;
      }
    );
    await this.tellPromoted(promoted);
    return outcome;
  }

  /**
   * PROMOTES THE FIRST IN LINE INTO EVERY PLACE THE FORM HAS FREE (`waitlist.ts`), in a transaction
   * of its own under the form's seat lock, then tells each person promoted, once. For the events
   * that free places with no submission write to share a transaction with: a capacity raised or
   * cleared by an edit (`update`, `publishChanges`, after their save), and a submit or a resume whose
   * own transaction promoted and then rolled back on a refusal. Every freeing that writes a row
   * promotes inside that write's transaction instead.
   *
   * THROWS on a failure, after logging it at ERROR: nothing retries a promotion on a timer, so the
   * caller's request fails visibly rather than leaving a free place with someone waiting unsaid.
   */
  async promoteWaitlist(formId: string, trigger: WaitlistTrigger): Promise<PromotedAnswer[]> {
    let promoted: PromotedAnswer[];
    try {
      promoted = await this.submissionRepo.manager.transaction(
        'READ COMMITTED',
        async (manager) => {
          await lockFormSeats(manager, formId);
          return promoteFromWaitlist(manager, formId, trigger, this.logger, this.onlineCollects);
        }
      );
    } catch (e: unknown) {
      this.logger.error(
        `[WAITLIST] ${trigger}: promotion on form ${formId.slice(0, 8)} FAILED - the place stays ` +
          'free and the answers waiting until the next capacity event of this form',
        e
      );
      throw e;
    }
    await this.tellPromoted(promoted);
    return promoted;
  }

  /**
   * WHAT A PAYMENT BUYS, RUN FOR A PROMOTION THAT CONVERTED A `paid_over_capacity` ANSWER TO `paid`
   * (`planPromotion`, `waitlist.ts`): the seat is given now, so the cotisation the payment could not
   * grant over capacity is granted (`fulfilPayment`, claimed on the row's own flag, so it runs once
   * however many callers reach it). The purchase record was written when the money landed.
   *
   * With `submissionIds`, the answers a promotion just committed - whichever promoter, through
   * `FormWaitlistNoticeService.afterCommit` (registered there by this service's constructor), so a
   * refund's conversion is run right after the refund's own commit. Without, THE DURABLE RETRY, never
   * an ordinary path: every promoted `paid` answer whose cotisation flag is still free - a process
   * stopped between a commit and its `afterCommit`, or a grant that failed and gave its claim back.
   * Run by the five-minute form job; finding any is logged at WARN. A try per answer: one failure
   * never costs the others theirs.
   */
  async fulfilConvertedPromotions(submissionIds?: readonly string[]): Promise<number> {
    const ids =
      submissionIds ??
      (
        (await this.submissionRepo.query(
          `SELECT id FROM submissions
            WHERE "paymentStatus" = 'paid' AND "promotedAt" IS NOT NULL
              AND "cotisationGrantedAt" IS NULL`
        )) as Array<{ id: string }>
      ).map((row) => row.id);
    if (ids.length === 0) return 0;
    if (!submissionIds) {
      this.logger.warn(
        `[WAITLIST] ${ids.length} converted promotion(s) still owe what their payment buys - running it now`
      );
    }
    for (const id of ids) {
      try {
        const row = await this.submissionRepo.findOne({
          where: { id, paymentStatus: 'paid' },
          select: {
            id: true,
            formId: true,
            userId: true,
            totalPaid: true,
            paymentStatus: true,
            paymentMethod: true,
          },
        });
        if (!row) {
          this.logger.log(
            `[WAITLIST] converted promotion ${id.slice(0, 8)} is no longer paid - nothing run`
          );
          continue;
        }
        // The row's OWN method: a cash promotee validated by hand is retried here too, and its
        // grant must say cash, as its validation did.
        await this.fulfilPayment(row, true, {
          grantedBy: 'system',
          paymentMethod: row.paymentMethod === 'cash' ? 'cash' : 'online',
          metadata: { submissionId: id, promotedFromWaitlist: true },
        });
      } catch (e: unknown) {
        this.logger.error(
          `[WAITLIST] what converted promotion ${id.slice(0, 8)} buys could not be run - retried by the next run`,
          e
        );
      }
    }
    return ids.length;
  }

  /**
   * Tells the people a committed promotion registered (`FormWaitlistNoticeService`, once each). A
   * notice that cannot be written leaves its claim free in the row, retried by the five-minute
   * `tellPending` - the only thing that job does for the waiting list.
   */
  private async tellPromoted(promoted: readonly PromotedAnswer[]): Promise<void> {
    if (promoted.length === 0) return;
    if (!this.waitlistNotice) {
      this.logger.error(
        `[WAITLIST] ${promoted.length} promotion(s) committed with no notifier wired - their notices are owed`
      );
      return;
    }
    await this.waitlistNotice.afterCommit(promoted);
  }

  /**
   * THE MEMBER LEAVES THE WAITING LIST (owner, 2026-11-23): their waiting answer is DELETED - it holds
   * no seat and carries no payment, so nothing of it is worth keeping (principle 1, "nous gardons le
   * moins de données possible"), and everyone behind moves up with no write. Only the answer's own
   * person, and only while it still waits: promoted meanwhile, it is a registration, withdrawn like
   * any other - a typed 409 `WAITLIST_ANSWER_NOT_WAITING`.
   */
  async leaveWaitlist(submissionId: string, callerId: string): Promise<{ ok: true }> {
    const [gone] = (await this.submissionRepo.query(
      `DELETE FROM submissions WHERE id = $1 AND "userId" = $2 AND "paymentStatus" = $3 RETURNING id`,
      [submissionId, callerId, WAITING]
    )) as [unknown[], number];
    if (gone.length === 0) {
      const row = await this.submissionRepo.findOne({
        where: { id: submissionId },
        select: { id: true, userId: true, paymentStatus: true },
      });
      // Another person's answer is not told apart from a missing one.
      if (!row || row.userId !== callerId)
        throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
      this.logger.log(
        `[WAITLIST] ${submissionId.slice(0, 8)} not left: it is ${row.paymentStatus}, no longer waiting`
      );
      throw new ConflictException({
        statusCode: 409,
        code: WAITLIST_ANSWER_NOT_WAITING,
        message: 'This answer is no longer on the waiting list.',
      });
    }
    this.logger.log(`[WAITLIST] ${submissionId.slice(0, 8)} left the waiting list by its member`);
    return { ok: true };
  }

  /**
   * THE CALLER'S SEAT HOLD ("Reserver ma place", owner 2026-11-17, migration 186): takes - or finds,
   * a second press answers the SAME hold, its clock unrestarted - a seat of a capped form for
   * `SEAT_HOLD_SECONDS`, so a person filling a long form does not lose the last seat to a faster
   * submitter. One per account and form. The seat is counted under the form's lock like every
   * capacity decision (`countSeatsTaken`, the person's own hold excepted), after the waiting list took
   * the places free to it; a full form refuses `FORM_FULL`. A form that holds none (uncapped, or
   * anonymous: a hold names its holder, which an anonymous form refuses to keep) is a typed 400
   * `SEAT_HOLD_NOT_AVAILABLE`; one the person already answers is `ALREADY_ANSWERED`. Answers the
   * seconds left, read from the database clock: the page counts down from it, never from a wall clock.
   */
  async holdSeat(formId: string, userId: string): Promise<{ secondsLeft: number }> {
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!form.maxSubmissions || form.anonymous) {
      this.logger.debug(
        `[HOLD] hold refused on ${formTag(form)}: capped=${!!form.maxSubmissions} anonymous=${form.anonymous}`
      );
      throw formRefusal(SEAT_HOLD_NOT_AVAILABLE, 'This form holds no seat.');
    }
    assertFormOpen(form);
    this.assertMaySubmit(form, await this.factsFor(form, userId));
    await this.assertRespondentReach(form, userId);
    const capacity = form.maxSubmissions;
    let promotedHere: PromotedAnswer[] = [];
    const secondsLeft = await this.submissionRepo.manager.transaction(
      'READ COMMITTED',
      async (manager) => {
        await this.assertAssociationLiveUnderLock(manager, form, 'submit');
        await lockFormSeats(manager, formId);
        // The places free to the waiting list go to it BEFORE a hold counts one, as a submit does.
        promotedHere = await promoteFromWaitlist(
          manager,
          formId,
          'submit',
          this.logger,
          this.onlineCollects
        );
        if (!form.allowMultipleSubmissions) {
          await this.assertNoOtherAnswer(manager, formId, userId, undefined);
        }
        const taken = await countSeatsTaken(manager, formId, userId);
        if (taken >= capacity) {
          this.logger.log(`[HOLD] hold refused on ${formTag(form)}: full (${taken}/${capacity})`);
          throw formRefusal(FORM_FULL, 'Form is full');
        }
        // A live hold keeps its clock (a second press is the same hold); a lapsed one restarts.
        const [row] = (await manager.query(
          `INSERT INTO form_seat_holds ("formId", "userId") VALUES ($1, $2)
           ON CONFLICT ("formId", "userId") DO UPDATE
              SET "heldAt" = CASE WHEN form_seat_holds.${LIVE_SEAT_HOLD_SQL}
                                  THEN form_seat_holds."heldAt" ELSE clock_timestamp() END
           RETURNING ceil(extract(epoch FROM "heldAt" + make_interval(secs => ${SEAT_HOLD_SECONDS}) - clock_timestamp()))::int AS "secondsLeft"`,
          [formId, userId]
        )) as Array<{ secondsLeft: number }>;
        this.logger.log(
          `[HOLD] ${formTag(form)}: seat held for ${userId.slice(0, 8)} (${taken + 1}/${capacity}, ${row.secondsLeft}s left)`
        );
        return Math.max(0, row.secondsLeft);
      }
    );
    await this.tellPromoted(promotedHere);
    return { secondsLeft };
  }

  /**
   * The caller gives their seat hold back ("Liberer ma place"). Idempotent: no hold is a no-op. A seat
   * given back frees a place, so the first in line is promoted into it under the same lock.
   */
  async releaseSeatHold(formId: string, userId: string): Promise<{ ok: true }> {
    let promoted: PromotedAnswer[] = [];
    await this.submissionRepo.manager.transaction('READ COMMITTED', async (manager) => {
      await lockFormSeats(manager, formId);
      const [gone] = (await manager.query(
        `DELETE FROM form_seat_holds WHERE "formId" = $1 AND "userId" = $2 RETURNING "formId"`,
        [formId, userId]
      )) as [unknown[], number];
      if (gone.length === 0) return;
      this.logger.log(
        `[HOLD] form ${formId.slice(0, 8)}: ${userId.slice(0, 8)} released their seat`
      );
      promoted = await promoteFromWaitlist(
        manager,
        formId,
        'hold-release',
        this.logger,
        this.onlineCollects
      );
    });
    await this.tellPromoted(promoted);
    return { ok: true };
  }

  /** The caller's live hold on a capped, named form as the page reads it, or null. */
  private async seatHoldOf(
    form: Pick<Form, 'id' | 'maxSubmissions' | 'anonymous'>,
    userId: string
  ): Promise<{ secondsLeft: number } | null> {
    if (!form.maxSubmissions || form.anonymous) return null;
    const secondsLeft = await this.seatHoldSecondsLeft(form.id, userId);
    return secondsLeft === null ? null : { secondsLeft };
  }

  /** The seconds the caller's live hold has left on the form, or null when they hold no seat. */
  private async seatHoldSecondsLeft(formId: string, userId: string): Promise<number | null> {
    const rows = (await this.submissionRepo.query(
      `SELECT ceil(extract(epoch FROM "heldAt" + make_interval(secs => ${SEAT_HOLD_SECONDS}) - now()))::int AS "secondsLeft"
         FROM form_seat_holds WHERE "formId" = $1 AND "userId" = $2 AND ${LIVE_SEAT_HOLD_SQL}`,
      [formId, userId]
    )) as Array<{ secondsLeft: number }>;
    return rows[0] ? Math.max(0, rows[0].secondsLeft) : null;
  }

  /**
   * Deletes the seat holds past their ten minutes and promotes the waiting list into the places they
   * freed, ONE FORM AT A TIME under its seat lock (a failure on one form is logged and leaves its
   * rows for the next run). NOT LOAD-BEARING FOR CAPACITY: every count reads a hold's own age, so a
   * late run only delays a promotion and tidies dead rows. Idempotent from the rows.
   */
  async expireLapsedSeatHolds(): Promise<number> {
    const forms = (await this.submissionRepo.query(
      `SELECT DISTINCT "formId" FROM form_seat_holds WHERE NOT (${LIVE_SEAT_HOLD_SQL})`
    )) as Array<{ formId: string }>;
    let expired = 0;
    for (const { formId } of forms) {
      try {
        const { deleted, promoted } = await this.submissionRepo.manager.transaction(
          'READ COMMITTED',
          async (manager) => {
            await lockFormSeats(manager, formId);
            const [rows] = (await manager.query(
              `DELETE FROM form_seat_holds WHERE "formId" = $1 AND NOT (${LIVE_SEAT_HOLD_SQL}) RETURNING "userId"`,
              [formId]
            )) as [unknown[], number];
            return {
              deleted: rows.length,
              promoted:
                rows.length > 0
                  ? await promoteFromWaitlist(
                      manager,
                      formId,
                      'hold-expiry',
                      this.logger,
                      this.onlineCollects
                    )
                  : [],
            };
          }
        );
        expired += deleted;
        await this.tellPromoted(promoted);
      } catch (e: unknown) {
        this.logger.error(
          `[HOLD] expiry on form ${formId.slice(0, 8)} FAILED - its holds stay for the next run`,
          e
        );
      }
    }
    if (expired > 0) this.logger.log(`[HOLD] Deleted ${expired} lapsed seat hold(s)`);
    return expired;
  }

  /**
   * A MANAGER PROMOTES ONE WAITING ANSWER BY HAND (owner, 2026-11-23): it becomes a registration NOW,
   * exactly as an automatic promotion makes it (`promoteWaitingRow`), whoever is before it and
   * whether or not a place is free - the automatic promotion already fills every free place, so a
   * promotion by hand is the manager's decision to take this person, above the capacity if the form
   * is full (logged with the count). Under the form's seat lock like every capacity decision; the
   * order of the others is untouched. Told once, like any promotion.
   */
  async promoteByHand(
    formId: string,
    submissionId: string,
    callerId: string,
    isGlobalAdmin: boolean
  ): Promise<{ ok: true; status: PromotedAnswer['status'] }> {
    const form = await this.assertFormManager(formId, callerId, isGlobalAdmin);
    const promoted = await this.submissionRepo.manager.transaction('READ COMMITTED', async (m) => {
      await lockFormSeats(m, formId);
      const row = await m.findOne(Submission, {
        where: { id: submissionId, formId, paymentStatus: WAITING },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) {
        this.logger.log(
          `[WAITLIST] by-hand promotion of ${submissionId.slice(0, 8)} refused: not waiting on form ${formId.slice(0, 8)}`
        );
        throw new ConflictException({
          statusCode: 409,
          code: WAITLIST_ANSWER_NOT_WAITING,
          message: 'This answer is no longer on the waiting list.',
        });
      }
      const plan = await planPromotion(m, row, this.logger);
      if (staysWaiting(plan)) {
        const twin = plan.stay === 'paid-twin-full';
        this.logger.log(
          `[WAITLIST] by-hand promotion of ${submissionId.slice(0, 8)} refused: ` +
            (twin
              ? "the same person's payment is over capacity and its option is full"
              : 'no place is left on its option')
        );
        throw new ConflictException(
          twin
            ? {
                statusCode: 409,
                code: WAITLIST_PAID_TWIN_FULL,
                message: 'This person already paid when their option was full: a refund is owed.',
              }
            : {
                statusCode: 409,
                code: WAITLIST_OPTION_FULL,
                message: 'No place is left on the option this answer picked.',
              }
        );
      }
      const status = plan.status;
      if (!(await promotionPayable(status, form, this.onlineCollects, m))) {
        this.logger.warn(
          `[WAITLIST] by-hand promotion of ${submissionId.slice(0, 8)} refused: it would be ${status}, ` +
            `and form ${formId.slice(0, 8)} can take no such payment now`
        );
        throw new ConflictException({
          statusCode: 409,
          code: WAITLIST_NO_PAYMENT_PATH,
          message: 'This answer would owe a payment the form cannot take now.',
        });
      }
      const held = (await m.sum(Submission, 'seats', seatHoldingWhere(formId))) ?? 0;
      const answer = await promoteWaitingRow(m, row, form, plan);
      this.logger.log(
        `[WAITLIST] by-hand: ${submissionId.slice(0, 8)} -> ${answer.status} on form ${formId.slice(0, 8)} ` +
          `by ${callerId.slice(0, 8)} (${held}/${form.maxSubmissions ?? 'unlimited'} seats held before` +
          `${form.maxSubmissions && held >= form.maxSubmissions ? ', above capacity' : ''})`
      );
      return answer;
    });
    await this.tellPromoted([promoted]);
    return { ok: true, status: promoted.status };
  }

  /**
   * Lists submissions waiting for cash validation on a given form. The rows carry the answers and
   * the respondent's identity, so it is the ANSWERS gate (owner, 2026-12-24): the form's own
   * managers, not the platform admin nor the parent BDE's super-admin unless seated.
   */
  async listPendingCash(formId: string, callerId: string, isGlobalAdmin: boolean) {
    this.logger.debug(
      `[FORMS] pending cash of ${formId.slice(0, 8)} asked, admin=${isGlobalAdmin}`
    );
    await this.assertFormAnswersReader(formId, callerId, isGlobalAdmin);
    const rows = await this.submissionRepo.find({
      where: { formId, paymentStatus: 'pending_cash' },
      order: { createdAt: 'ASC' },
    });
    return rows.map(toManagerView);
  }

  /**
   * Validates a cash submission - marks as paid and grants the tag if configured.
   * Requires form manager rights (form owner or MANAGE_FORMS flag).
   */
  async validateCashPayment(
    formId: string,
    submissionId: string,
    validatedBy: string,
    isGlobalAdmin: boolean
  ) {
    await this.assertFormManager(formId, validatedBy, isGlobalAdmin);
    const outcome = await this.moveLockedSubmission(submissionId, 'pending_cash', 'paid', {
      formId,
    });
    if (outcome === 'missing')
      throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    if (typeof outcome !== 'object') {
      const current = await this.submissionRepo.findOne({ where: { id: submissionId, formId } });
      if (
        current &&
        SETTLED_PAYMENT_STATUSES.has(current.paymentStatus) &&
        current.paymentMethod === null &&
        (current.paymentRequestId || current.stripeSessionId)
      ) {
        // The answer the manager is validating was paid ONLINE meanwhile (a switched answer's
        // former request, `markPaid`): no cash is owed, and any cash taken must go back.
        this.logger.error(
          `[Forms] cash validation of submission ${submissionId} by ${validatedBy}: the answer was ` +
            `already paid online (${current.paymentStatus}) - if the payer also handed over cash, a refund is owed`
        );
        throw new ConflictException({
          statusCode: 409,
          code: CASH_ALREADY_PAID_ONLINE,
          message: 'This answer was already paid online.',
        });
      }
      this.logger.log(
        `[Forms] cash validation of submission ${submissionId}: ${current?.paymentStatus ?? 'gone'}, already processed`
      );
      return { ok: true, message: 'Already processed' };
    }
    this.logger.log(`[Forms] Cash validated for submission ${submissionId} by ${validatedBy}`);

    // Credits the validator rather than `system`, which is why the granter is a parameter.
    await this.fulfilPayment(outcome.moved, true, {
      grantedBy: validatedBy,
      paymentMethod: 'cash',
      metadata: { submissionId, validatedBy, paymentMethod: 'cash' },
    });
    return { ok: true };
  }

  /** Cancels a cash submission awaiting validation. Requires form manager rights. */
  async cancelCashPayment(
    formId: string,
    submissionId: string,
    callerId: string,
    isGlobalAdmin: boolean
  ) {
    await this.assertFormManager(formId, callerId, isGlobalAdmin);
    const outcome = await this.moveLockedSubmission(submissionId, 'pending_cash', 'cancelled', {
      formId,
      cancelledBy: 'manager',
    });
    if (outcome === 'missing')
      throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    return { ok: true };
  }

  /**
   * The answers owed their one notice before the cash hold expires (`cash-reminder.ts`): still
   * waiting for cash, a member's, due by now, not expired yet, not told. Read on the database clock,
   * the clock the expiry below compares with; each row is CLAIMED before it is told
   * (`claimCashReminder`), so two overlapping runs tell nobody twice.
   */
  async dueCashReminders(): Promise<DueCashReminder[]> {
    const rows: DueCashReminder[] = await this.submissionRepo.query(
      `SELECT s.id AS "submissionId", s."userId", s."formId", f.title AS "formTitle",
              f."associationId", a.name AS "associationName", a."logoUrl" AS "associationLogoUrl"
         FROM submissions s
         JOIN forms f ON f.id = s."formId"
         LEFT JOIN associations a ON a.id = f."associationId"
        WHERE s."paymentStatus" = 'pending_cash'
          AND s."userId" IS NOT NULL
          AND s."cashReminderNotifiedAt" IS NULL
          AND COALESCE(s."cashReminderDueAt", s."cashExpiresAt" - make_interval(secs => $1)) <= now()
          AND s."cashExpiresAt" > now()
          AND f."deletedAt" IS NULL`,
      // A row written by an older image during a rolling deploy carries no due date: it is owed
      // its notice by the rule's longest lead, the value migration 179 backfilled.
      [CASH_REMINDER_LEAD_MS / 1000]
    );
    this.logger.debug(`[Forms] cash reminders due: ${rows.length}`);
    return rows;
  }

  /**
   * Stamps `cashReminderNotifiedAt` IF it is still unset and the answer still waits for cash, and
   * says whether this run is the one that set it - THE STAMP IS THE CLAIM (the opening reminder's
   * rule): a replica overlapping a deploy, or a cash validation landing meanwhile, tells nobody.
   */
  async claimCashReminder(submissionId: string): Promise<boolean> {
    const result = await this.submissionRepo
      .createQueryBuilder()
      .update()
      .set({ cashReminderNotifiedAt: () => 'now()' })
      .where('id = :id', { id: submissionId })
      .andWhere('"cashReminderNotifiedAt" IS NULL')
      .andWhere('"paymentStatus" = :status', { status: 'pending_cash' })
      .execute();
    if (result.affected) return true;
    this.logger.log(
      `[Forms] cash reminder for ${submissionId} not claimed: already told, or no longer waiting for cash`
    );
    return false;
  }

  /**
   * The answers owed their ONE notice before the balance of a payment in two times is due
   * (`balance-reminder.ts`): holding their seat on the deposit, the balance unpaid, the form's date
   * ahead and within the lead, not told. Read on the database clock.
   */
  async dueBalanceReminders(): Promise<DueBalanceReminder[]> {
    const rows: DueBalanceReminder[] = await this.submissionRepo.query(
      `SELECT s.id AS "submissionId", s."userId", s."formId", f.title AS "formTitle",
              f."associationId", a.name AS "associationName", a."logoUrl" AS "associationLogoUrl"
         FROM submissions s
         JOIN forms f ON f.id = s."formId"
         LEFT JOIN associations a ON a.id = f."associationId"
        WHERE ${BALANCE_REMINDER_DUE_SQL}`
    );
    this.logger.debug(`[Forms] balance reminders due: ${rows.length}`);
    return rows;
  }

  /**
   * Stamps `balanceReminderNotifiedAt` IF the answer is still owed its notice (the SAME predicate as the
   * scan), and says whether this run is the one that set it - THE STAMP IS THE CLAIM: a replica
   * overlapping a deploy, or a balance paid meanwhile, tells nobody.
   */
  async claimBalanceReminder(submissionId: string): Promise<boolean> {
    const [, affected] = (await this.submissionRepo.query(
      `UPDATE submissions s SET "balanceReminderNotifiedAt" = now()
         FROM forms f
        WHERE s.id = $1 AND f.id = s."formId" AND ${BALANCE_REMINDER_DUE_SQL}`,
      [submissionId]
    )) as [unknown, number];
    if (affected > 0) return true;
    this.logger.log(
      `[Forms] balance reminder for ${submissionId} not claimed: already told, paid, or no longer due`
    );
    return false;
  }

  /** Releases a claim whose notice could not be written, so the next run tells the member. */
  async releaseBalanceReminder(submissionId: string): Promise<void> {
    await this.submissionRepo.update(submissionId, { balanceReminderNotifiedAt: null });
  }

  /** Releases a claim whose notice could not be written, so the next run tells the member. */
  async releaseCashReminder(submissionId: string): Promise<void> {
    await this.submissionRepo.update(submissionId, { cashReminderNotifiedAt: null });
  }

  /** Called by the hourly cron - expires cash submissions past their deadline. */
  async expireStalecashPayments(): Promise<number> {
    const count = await this.expirePerForm(
      'cash-expiry',
      `"paymentStatus" = 'pending_cash' AND "cashExpiresAt" IS NOT NULL AND "cashExpiresAt" < now()`,
      []
    );
    if (count > 0) {
      this.logger.log(`[Forms] Expired ${count} stale cash payment(s)`);
    }
    return count;
  }

  /**
   * Moves to `expired` every row matching `due` (SQL over `submissions`, its parameters `params` as
   * `$1`...), ONE FORM AT A TIME: each form's expiry takes its seat lock first and promotes the first
   * in line into the places it freed IN THE SAME TRANSACTION (`promoteFromWaitlist`), so an expiry
   * and its promotion commit together or not at all. A try per form: one form's failure (logged at
   * ERROR) leaves its rows as they are for the next run and costs the other forms nothing. Answers
   * how many rows were expired. Idempotent from the rows: `due` names the only states it moves out of.
   */
  private async expirePerForm(
    trigger: Extract<WaitlistTrigger, 'cash-expiry' | 'online-expiry'>,
    due: string,
    params: unknown[]
  ): Promise<number> {
    const forms = (await this.submissionRepo.query(
      `SELECT DISTINCT "formId" FROM submissions WHERE ${due}`,
      params
    )) as Array<{ formId: string }>;
    const formParam = `$${params.length + 1}`;
    let expired = 0;
    for (const { formId } of forms) {
      try {
        const { moved, promoted } = await this.submissionRepo.manager.transaction(
          'READ COMMITTED',
          async (manager) => {
            await lockFormSeats(manager, formId);
            const [rows] = (await manager.query(
              `UPDATE submissions SET "paymentStatus" = 'expired'${
                trigger === 'online-expiry' ? ', "cashSwitchClaimId" = NULL' : ''
              }
                WHERE "formId" = ${formParam} AND ${due} RETURNING id`,
              [...params, formId]
            )) as [unknown[], number];
            return {
              moved: rows.length,
              promoted:
                rows.length > 0
                  ? await promoteFromWaitlist(
                      manager,
                      formId,
                      trigger,
                      this.logger,
                      this.onlineCollects
                    )
                  : [],
            };
          }
        );
        expired += moved;
        await this.tellPromoted(promoted);
      } catch (e: unknown) {
        this.logger.error(
          `[Forms] ${trigger} on form ${formId.slice(0, 8)} FAILED - its rows stay as they are for the next run`,
          e
        );
      }
    }
    return expired;
  }

  /**
   * The instant a `pending` online answer's hold has ended by, read ONCE from the database clock
   * (`PENDING_HOLD_CUTOFF_SQL`, the clock every hold count reads) - so the reconciliation and the
   * expiry of one tick select by the SAME instant.
   */
  async pendingHoldCutoff(): Promise<Date> {
    const [{ cutoff }] = await this.submissionRepo.query(
      `SELECT ${PENDING_HOLD_CUTOFF_SQL} AS cutoff`
    );
    return new Date(cutoff);
  }

  /**
   * Moves every online `pending` submission past the hold to `expired` (PP3).
   *
   * THE SEAT IS ALREADY FREE BEFORE THIS RUNS: every count reads the hold from the row itself
   * (`seatHoldingWhere`), so this job only makes the row SAY what it already is, for the manager's
   * list and the export. It never deletes: the row is the trace a late payment is matched against
   * (`markPaid`). Idempotent from the row - the `WHERE` names the only state it moves out of, so a
   * second run, or two overlapping ones, find nothing left to move.
   *
   * `cutoff` is the tick's ONE hold cutoff (`pendingHoldCutoff`), the same instant the Lydia
   * reconciliation selected its rows by just before: a row whose hold ends between the two is then
   * neither read nor expired this tick, but both next tick - never expired unread.
   */
  async expireStalePendingPayments(cutoff: Date): Promise<number> {
    // A promoted answer owing its payment (`payment_due`) has the same hold, from its promotion. The
    // cutoff is an INSTANT, compared as `PENDING_HOLD_CUTOFF_SQL` was: the column is a `timestamp`
    // with no zone, and an uncast parameter would be read as one, dropping the offset the driver sends.
    // A switch-to-cash claim ends with the hold it protected (`claimCashSwitch`): one a crash left is
    // cleared by the same write (`expirePerForm`), so a dead claim never outlives the row's own hold.
    // A switch still running finds the row `expired` and re-takes a seat like any released answer.
    const count = await this.expirePerForm(
      'online-expiry',
      `"paymentStatus" IN ('pending', '${PAYMENT_DUE}') AND "paymentRequestedAt" <= CAST($1 AS timestamptz)`,
      [cutoff]
    );
    if (count > 0) {
      this.logger.log(`[Forms] Expired ${count} online payment(s) left pending past the hold`);
    }
    return count;
  }

  /**
   * Clears the visitor key of every guest answer that no longer WAITS for its payment (PP5,
   * `guest-visitor.ts`). The key exists to be counted against the ceiling, and only a waiting
   * answer is counted, so it is personal data with nothing left to do: it goes. Run by the expiry
   * job after it has moved stale `pending` rows to `expired`, so those go in the same tick.
   * Idempotent from the rows - the `WHERE` names only keys still set on rows that stopped waiting.
   */
  async forgetSettledGuestVisitors(): Promise<number> {
    const result = await this.submissionRepo
      .createQueryBuilder()
      .update()
      .set({ guestVisitorKey: null })
      .where('"guestVisitorKey" IS NOT NULL')
      .andWhere('"paymentStatus" NOT IN (:...waiting)', { waiting: ['pending', 'pending_cash'] })
      .execute();
    const count = result.affected ?? 0;
    if (count > 0) {
      this.logger.log(`[Forms] Forgot the visitor of ${count} guest answer(s) no longer waiting`);
    }
    return count;
  }

  /**
   * Adds price modifiers for each selected option to the running total and pushes matching
   * line-item entries.
   *
   * One modifier per option now, not one per audience: a submitter's audience is expressed by the
   * cell of the pricing grid they land in, and a question the grid prices on is skipped by the
   * caller entirely.
   */
  private calculateModifiers(
    item: any,
    answer: any,
    total: number,
    lines: any[],
    currency: string
  ): number {
    let currentTotal = total;
    const process = (optId: string) => {
      const opt = item.options?.find((o: any) => o.id === optId);
      if (!opt) return;
      const modifier = opt.priceModifier;
      if (modifier > 0) {
        currentTotal += modifier;
        lines.push({
          price_data: {
            currency,
            product_data: { name: `${item.label}: ${opt.label}` },
            unit_amount: modifier,
          },
          quantity: 1,
        });
      }
    };

    if (Array.isArray(answer)) {
      answer.forEach((a) => typeof a === 'string' && process(a));
    } else if (typeof answer === 'string') {
      process(answer);
    }

    return currentTotal;
  }

  /**
   * What an answer stores about its respondent (`respondent-identity.ts`, owner 2026-11-16).
   *
   * - A guest, or any respondent of an ANONYMOUS form, is read from no account: the declared fields
   *   the form asks are judged (every one required, none unasked), else null.
   * - EXCEPT the cursus of an anonymous form that ticked it (owner, 2026-11-21): a member's is read
   *   from the account, the rest declared, and a guest (no account) still declares it. Only for a
   *   build that announces it (`predatesAnonymousCursusJoin`).
   * - A member of a NAMED form is never asked: a declared field is refused, and the fields the form
   *   joins are read from core-service at this moment - never from the request - and stored as a
   *   snapshot. A form that joins nothing reads nothing and stores `{ source: 'account' }`.
   */
  private async respondentIdentityFor(
    form: Form,
    input: SubmitFormDto & SubmitClient,
    guest: boolean
  ): Promise<RespondentIdentity | null> {
    if (!guest) this.assertJoinAnnounced(form, input);
    if (!guest && form.anonymous && joinedAccountFields(form).includes('cursus')) {
      // The form reads the cursus from the account (owner, 2026-11-21) - for a member whose build can
      // SAY so before sending. An older build cannot, so it is asked the cursus as it always was.
      // No form id on this path: the logs of an anonymous submit must not link a person to a form.
      if (predatesAnonymousCursusJoin(input.clientVersion) || input.announcedFields === undefined) {
        this.logger.log(
          '[LEGACY] an anonymous form joining the cursus, answered by a build older than ' +
            `${ANONYMOUS_CURSUS_JOIN_MIN_CLIENT_VERSION} (or announcing nothing): asked it instead`
        );
      } else {
        const declared = declaredIdentityFor(
          askedOfMember(form),
          input,
          identityFormId(form),
          await loadGrid(this.formRepo.manager)
        );
        const account = input.userId
          ? await this.pricingFacts.accountIdentity(input.userId, { anonymous: true })
          : null;
        this.logger.debug(
          `[FORMS] anonymous submit: cursus read from the account (core-service), ` +
            (declared ? 'rest declared' : 'nothing else asked')
        );
        return anonymousMemberSnapshot(declared, account);
      }
    }
    if (guest || form.anonymous) {
      return declaredIdentityFor(
        askedDeclaredFields(form.guestFields),
        input,
        identityFormId(form),
        await loadGrid(this.formRepo.manager),
        predatesDeclaredFields(input.clientVersion)
      );
    }
    // Nothing is asked here, so the grid is never read: only a declared field the form did not ask is refused.
    declaredIdentityFor([], input, form.id, NO_GRID);
    const joined = joinedAccountFields(form);
    if (joined.length === 0 || !input.userId) return accountSnapshot([], null);
    // The names and the campus are read here, from the shared table: the default form (the two
    // names) reaches no other service. Only a cursus or a status asks core-service its rule.
    const core = joinsNeedCore(joined);
    const account = core
      ? await this.pricingFacts.accountIdentity(input.userId)
      : await this.sharedAccountFields(input.userId);
    this.logger.debug(
      `[FORMS] submit form=${form.id.slice(0, 8)} joins ${joined.join(',')} from the account ` +
        `(${core ? 'core-service' : 'shared users table'})`
    );
    return accountSnapshot(joined, account);
  }

  /**
   * A MEMBER IS JOINED ONLY TO WHAT THEIR PAGE TOLD THEM (principle 1, review 2026-11-21).
   * The page sends the account fields it displayed (`announcedFields`); a form whose join changed
   * since it loaded (an organiser ticked a box on a live form) is refused
   * `FORM_RESPONDENT_FIELDS_CHANGED` before anything is read or written, and the page reloads and
   * keeps the answer. A build that sends nothing is humoured on a NAMED form ([LEGACY]); on an
   * anonymous one it is never joined (`respondentIdentityFor`).
   */
  private assertJoinAnnounced(form: Form, input: SubmitFormDto & SubmitClient): void {
    const joined = joinedAccountFields(form);
    if (input.announcedFields === undefined) {
      if (joined.length > 0 && !form.anonymous) {
        this.logger.log(
          '[LEGACY] a submit to a form joining account fields announces none (a build older than ' +
            `${ANONYMOUS_CURSUS_JOIN_MIN_CLIENT_VERSION}): joined as before`
        );
      }
      return;
    }
    if (announcedMatchesJoined(input.announcedFields, joined)) return;
    this.logger.log(
      '[FORMS] submit refused: the form joins other account fields than its page announced ' +
        `(announced ${input.announcedFields.length}, joined ${joined.length})`
    );
    throw formRefusal(
      FORM_RESPONDENT_FIELDS_CHANGED,
      'What this form joins from your account changed since you opened it.'
    );
  }

  /**
   * The names and the campus of an account, from the `users` table social-service shares with
   * core-service - read as the responses list reads names (`legacyNames`). Null, accused, for an
   * account the table does not hold (erased between sign-in and submit): joined empty, as
   * core-service's `RESPONDENT_UNKNOWN` is.
   */
  private async sharedAccountFields(userId: string): Promise<SharedAccountFields | null> {
    const rows: SharedAccountFields[] = await this.formRepo.manager.query(
      `SELECT "firstName", "lastName", campus FROM users WHERE id = $1`,
      [userId]
    );
    const row = rows[0];
    if (!row) {
      this.logger.warn(
        `[FORMS] respondent identity MISS user=${userId.slice(0, 8)} - no such row in users, joined empty`
      );
      return null;
    }
    return {
      firstName: row.firstName ?? null,
      lastName: row.lastName ?? null,
      campus: row.campus ?? null,
    };
  }

  /**
   * The account names of the answers given before migration 174 (no snapshot): read live, as every
   * answer's always were. Only those rows' accounts are asked.
   */
  private async legacyNames(
    manager: EntityManager,
    rows: readonly { userId: string | null; respondentIdentity?: RespondentIdentity | null }[]
  ): Promise<Map<string, { firstName: string | null; lastName: string | null }>> {
    const ids = legacyNameIds(rows);
    const live = new Map<string, { firstName: string | null; lastName: string | null }>();
    if (ids.length === 0) return live;
    const found: { id: string; firstName: string | null; lastName: string | null }[] =
      await manager.query(`SELECT id, "firstName", "lastName" FROM users WHERE id = ANY($1)`, [
        ids,
      ]);
    found.forEach((r) => live.set(r.id, { firstName: r.firstName, lastName: r.lastName }));
    return live;
  }

  /**
   * Releases an anonymous form's waiting answers as its state allows, on behalf of a manager's
   * action or read - which is answered whatever happens here. A failure is logged as one (the answers
   * stay held, safely, and the hourly sweep releases them), never turned into the caller's 500.
   */
  private async releaseOrAccuse(
    formId: string,
    during: 'close' | 'read' | 'export',
    now?: Date
  ): Promise<void> {
    try {
      await releaseHeldAnswers(this.submissionRepo.manager, formId, now);
    } catch (e) {
      this.logger.error(
        `[FORMS] releasing the waiting anonymous answers failed during a ${during} of form ` +
          `${formId.slice(0, 8)}; they stay held for the sweep`,
        e
      );
    }
  }

  /**
   * The anonymous answers of a form waiting for their batch, and the batch size: the responses
   * screen says how many are not listed yet and why. Read AFTER the release a read triggers, so a
   * closed form answers 0. Zero on a named form, which holds nothing.
   */
  async heldAnswers(formId: string): Promise<{ held: number; batchSize: number }> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (form?.anonymous) await this.releaseOrAccuse(formId, 'read');
    const held = await heldAnswerCount(this.submissionRepo.manager, formId);
    return { held, batchSize: ANONYMOUS_BATCH_SIZE };
  }

  /**
   * Returns all submissions for a form enriched with the submitter's first/last name, a payment
   * that landed over capacity first (`overCapacityFirst`): it is the one row the organiser owes
   * something to.
   */
  async getSubmissions(formId: string) {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    // A form that stopped taking answers delivers the ones still waiting for their batch first.
    if (form?.anonymous) await this.releaseOrAccuse(formId, 'read');
    // An anonymous form lists in the order of a random id, never of arrival: the order of insertion
    // is a clock the week-precision `createdAt` was cut to hide.
    // The waiting list apart, after every registration, in arrival order (`waitlist.ts`).
    const subs = waitingLast(
      overCapacityFirst(
        await this.submissionRepo.find({
          where: { formId },
          order: form?.anonymous ? { id: 'ASC' } : { createdAt: 'DESC' },
        })
      )
    );
    // WHICH ANSWERS HOLD A SEAT, from the SAME predicate the capacity checks count (`seatHoldingWhere`,
    // the hold's clock included): the client never re-implements the 30-minute rule, it reads this.
    const seatHolders = new Set(
      (
        await this.submissionRepo.find({ select: { id: true }, where: seatHoldingWhere(formId) })
      ).map((row) => row.id)
    );
    const overCapacityUsers = new Set(
      subs.filter((r) => r.paymentStatus === 'paid_over_capacity' && r.userId).map((r) => r.userId)
    );
    this.logger.debug(
      `getSubmissions: form ${formId.slice(0, 8)} ${subs.length} answer(s), ${seatHolders.size} hold a seat`
    );
    // A member's name is the answer's snapshot; only an answer older than it reads the account.
    const live = await this.legacyNames(this.submissionRepo.manager, subs);
    // The files among these answers: a purged one reads "file deleted" instead of offering a
    // download, a live one is saved under its name. Asked only of a form that has a file question.
    const files = hasFileQuestion(form?.items)
      ? await this.formFiles.answerFiles(subs.map((s) => s.id))
      : new Map<string, AnswerFileState>();
    return subs.map((s) => {
      const cited = Object.values(s.answers ?? {}).filter(
        (value): value is string => typeof value === 'string' && files.has(value)
      );
      const names = s.userId ? respondentNames(s, live) : { firstName: null, lastName: null };
      return {
        ...toManagerView(s),
        holdsSeat: seatHolders.has(s.id),
        // A waiting answer whose person ALSO paid over capacity: a refund is owed and the answer
        // cannot be seated meanwhile (`planPromotion`) - the manager's list says so.
        paidTwinOverCapacity:
          s.paymentStatus === 'waiting' && !!s.userId && overCapacityUsers.has(s.userId),
        firstName: names.firstName,
        lastName: names.lastName,
        deletedFileIds: cited.filter((id) => files.get(id)!.purged),
        fileNames: Object.fromEntries(
          cited.filter((id) => !files.get(id)!.purged).map((id) => [id, files.get(id)!.fileName])
        ),
      };
    });
  }

  /**
   * A MANAGER REVIEWS ONE ANSWER (G-REVIEW, `answer-review.ts`): sets or clears its status and its
   * private note. The caller has already been parsed (`parseReviewPatch`); the reader gate runs
   * HERE so no route can reach the write without it. Refused `409 FORM_REVIEW_ANONYMOUS` on an
   * anonymous form (no person to judge), `404` on an answer that is not this form's. Writes who and
   * when with the change, and answers the manager's view of the row's review.
   */
  async reviewSubmission(
    formId: string,
    submissionId: string,
    callerId: string,
    isGlobalAdmin: boolean,
    patch: ReviewPatch
  ): Promise<{
    reviewStatus: string | null;
    reviewNote: string | null;
    reviewedAt: Date | null;
  }> {
    this.logger.debug(
      `[FORMS] review of submission ${submissionId.slice(0, 8)} on form ${formId.slice(0, 8)} by ${callerId.slice(0, 8)}: ` +
        `status=${'status' in patch ? (patch.status ?? 'cleared') : 'kept'} note=${'note' in patch ? (patch.note ? 'set' : 'cleared') : 'kept'}`
    );
    const form = await this.assertFormAnswersReader(formId, callerId, isGlobalAdmin);
    if (form.anonymous) {
      this.logger.log(
        `[FORMS] review of submission ${submissionId.slice(0, 8)} refused: form ${formId.slice(0, 8)} is anonymous`
      );
      throw new ConflictException(formAreaRefusal('FORM_REVIEW_ANONYMOUS'));
    }
    const sub = await this.submissionRepo.findOne({ where: { id: submissionId, formId } });
    if (!sub) {
      this.logger.log(
        `[FORMS] review refused: submission ${submissionId.slice(0, 8)} is not on form ${formId.slice(0, 8)}`
      );
      throw new NotFoundException(formAreaRefusal('FORM_SUBMISSION_NOT_FOUND'));
    }
    // ONE statement, only the keys sent: a status saved while another manager saves the note keeps
    // both (no read-merge-write), and the row's account must still be the one just read, so a review
    // never lands on a seat the account erasure anonymised in between (`account-erasure.ts`).
    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };
    const statusExpr =
      'status' in patch ? `${bind(patch.status ?? null)}::varchar` : '"reviewStatus"';
    const noteExpr = 'note' in patch ? `${bind(patch.note ?? null)}::text` : '"reviewNote"';
    const sets: string[] = [];
    if ('status' in patch) sets.push(`"reviewStatus" = ${statusExpr}`);
    if ('note' in patch) sets.push(`"reviewNote" = ${noteExpr}`);
    // A review emptied of both parts is no review: nobody is shown as "reviewed" with nothing in it.
    const emptyExpr = `(${statusExpr} IS NULL AND ${noteExpr} IS NULL)`;
    const caller = bind(callerId);
    sets.push(`"reviewedBy" = CASE WHEN ${emptyExpr} THEN NULL ELSE ${caller}::varchar END`);
    sets.push(`"reviewedAt" = CASE WHEN ${emptyExpr} THEN NULL ELSE now() END`);
    const where = `id = ${bind(submissionId)} AND "formId" = ${bind(formId)} AND "userId" IS NOT DISTINCT FROM ${bind(sub.userId)}::varchar`;
    const [rows] = (await this.submissionRepo.manager.query(
      `UPDATE submissions SET ${sets.join(', ')} WHERE ${where} RETURNING "reviewStatus", "reviewNote", "reviewedAt"`,
      params
    )) as [
      { reviewStatus: string | null; reviewNote: string | null; reviewedAt: Date | null }[],
      number,
    ];
    if (rows.length === 0) {
      // Erased, moved or deleted between the read and the write: nothing is written.
      this.logger.warn(
        `[FORMS] review of submission ${submissionId.slice(0, 8)} lost a race: the row changed since it was read`
      );
      throw new ConflictException(formAreaRefusal('FORM_REVIEW_ROW_CHANGED'));
    }
    const stored = rows[0];
    this.logger.log(
      `[FORMS] submission ${submissionId.slice(0, 8)} of form ${formId.slice(0, 8)} reviewed by ${callerId.slice(0, 8)}: ` +
        `status=${stored.reviewStatus ?? 'none'} note=${stored.reviewNote ? 'yes' : 'no'}`
    );
    return stored;
  }

  /**
   * The accounts that answered a NAMED, INTERNAL form, for a group made of them (owner, 2026-11-19;
   * `form-respondents.ts`). The caller has already asserted the form manager - whoever reads the
   * named answers. An anonymous or public form is refused here, whatever the client drew, and an
   * account the `users` table no longer holds is COUNTED in `departed`, never listed.
   */
  async respondentsForGroup(formId: string): Promise<{
    respondents: { id: string; firstName: string | null; lastName: string | null }[];
    departed: number;
  }> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    const refusal = respondentGroupRefusal(form);
    if (refusal) {
      this.logger.log(`[FORMS] respondents of form ${formId.slice(0, 8)} refused: ${refusal}`);
      throw new ConflictException({
        statusCode: 409,
        code: refusal,
        message: 'The respondents of this form cannot be grouped.',
      });
    }
    const ids = respondentIds(
      await this.submissionRepo.find({
        select: { userId: true, paymentStatus: true },
        where: { formId },
        order: { createdAt: 'ASC' },
      })
    );
    const found: { id: string; firstName: string | null; lastName: string | null }[] =
      ids.length === 0
        ? []
        : await this.submissionRepo.manager.query(
            `SELECT id, "firstName", "lastName" FROM users WHERE id = ANY($1)`,
            [ids]
          );
    const byId = new Map(found.map((row) => [row.id, row]));
    const respondents = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    const departed = ids.length - respondents.length;
    this.logger.debug(
      `[FORMS] respondents of form ${formId.slice(0, 8)}: ${respondents.length} listed, ${departed} departed`
    );
    return { respondents, departed };
  }

  /**
   * The per-question results of a form (G-RESULTS), aggregated by SQL over the counted answers -
   * never by shipping the answers (`form-results.ts`, which carries the rules: what counts, the
   * stated denominator, the anonymity floor). The caller has already asserted the form manager.
   */
  async getResults(formId: string): Promise<FormResults> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    // READ ONLY, AND WITH THE JIT OFF FOR THIS TRANSACTION: the planner costs a nested `jsonb_each`
    // at 1000 rows per level, crosses the JIT threshold, and compiled the survey-grid statement for
    // 430-500 ms to run a 7 ms query (measured on production's 690 answers, 2026-11-21).
    // `SET LOCAL` ends with the transaction, so the pooled connection is left as it was found.
    const results = await this.submissionRepo.manager.transaction(async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      await manager.query('SET LOCAL jit = off');
      return computeFormResults((sql, params) => manager.query(sql, params), {
        id: form.id,
        anonymous: form.anonymous === true,
        items: form.items as ResultsItem[],
      });
    });
    this.logger.debug(
      `[FORMS] results of ${formId.slice(0, 8)}: ${results.totalAnswers} answers, ` +
        `${results.questions.length} questions`
    );
    return results;
  }

  /**
   * Generates an Excel workbook (.xlsx) with one row per submission and one column per form item.
   *
   * THE WORDS COME FROM THE CALLER AND THIS SERVICE HAS NONE OF ITS OWN. It has no Paraglide, no
   * locale and no way to acquire either, so until 2026-09-22 it wrote `Timestamp`, `First name`,
   * `Amount paid` and the raw `free` enum into a file a French user opens. `labels` is validated by
   * the controller and mirrored by the client's `ExportLabels`.
   *
   * A FREE FORM GETS NEITHER THE AMOUNT COLUMN NOR THE STATUS ONE, the same rule the responses table
   * applies on screen and for the same reason: when `requiresPayment` is false every amount is 0 and
   * every status is `free`, so both columns are one repeated value down the whole sheet.
   */
  async exportSubmissions(
    formId: string,
    labels: ExportLabels,
    format: SubmissionsExportFormat = 'xlsx'
  ): Promise<{ buffer: Buffer; title: string; extension: 'xlsx' | 'csv' }> {
    const form = await this.formRepo.findOne({ where: { id: formId } });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    // Refused BEFORE any read when a grid form's words are missing: never a file half in English.
    const gridWords = productGridExportLabels(form.items, labels);
    // A CSV is one grid sheet: a form without a grid is refused here, not written empty.
    assertExportFormatFits(format, gridWords);
    // As the responses list: a form that stopped taking answers delivers the waiting ones first.
    if (form.anonymous) await this.releaseOrAccuse(formId, 'export');

    // Same order as the responses list, a payment over capacity first.
    // The waiting list apart, after every registration, in arrival order (`waitlist.ts`).
    const submissions = waitingLast(
      overCapacityFirst(
        await this.submissionRepo.find({
          where: { formId },
          order: form.anonymous ? { id: 'ASC' } : { createdAt: 'DESC' },
        })
      )
    );

    // Each answer's name: its snapshot, the guest's typed one, or - for an answer given before the
    // snapshot (migration 174) - the account's, read live as it always was. Keyed by answer.
    const live = await this.legacyNames(this.formRepo.manager, submissions);
    const nameMap = new Map(submissions.map((s) => [s.id, respondentNames(s, live)]));
    // The promo and formation, status and campus columns (`respondent-identity.ts`): written when
    // the form joins or asks the field, or an answer carries it from when it did.
    const identityColumns = identityColumnsOf(form, submissions);
    if (identityColumns.length > 0 && !labels.identity) {
      // A store build older than the account fields sends no identity words: the organiser still
      // gets the export, in the words that build's French would have sent.
      this.logger.log(
        `[LEGACY] export of ${formId.slice(0, 8)} without identity words (a build older than the ` +
          'account fields): written in the default ones'
      );
    }
    // The campus words default to the GRID's labels (WP-D1b): a build that sends no word for a campus
    // (or no identity words at all) still gets the names an admin set, never a hard-coded list.
    const gridCampusWords =
      identityColumns.length > 0
        ? Object.fromEntries(
            (await loadGrid(this.formRepo.manager)).campuses.map((c) => [c.slug, c.label])
          )
        : {};
    const identityWords =
      identityColumns.length > 0
        ? {
            ...LEGACY_IDENTITY_EXPORT_LABELS,
            ...labels.identity,
            campuses: { ...gridCampusWords, ...labels.identity?.campuses },
          }
        : undefined;
    // Certified and declared promos are never mixed silently (review, 2026-11-21): once an
    // answer's cursus came from the account, each row says which it is.
    const sourceColumn = showsCursusSource(form, submissions);

    const workbook = new ExcelJS.Workbook();
    // A title Excel refuses ("19/11") made the whole export a 500 (2026-11-13).
    const sheet = workbook.addWorksheet(safeWorksheetName(form.title));

    // An anonymous form's sheet has no name columns and only a WEEK: its date is the Monday that
    // starts it (`anonymousAnswerWeekSql`), under the header the client sends for it ("Semaine du").
    const headers: Partial<ExcelJS.Column>[] = [
      {
        header: labels.date,
        key: 'date',
        width: 22,
        style: { numFmt: form.anonymous ? 'dd/mm/yyyy' : 'dd/mm/yyyy hh:mm:ss' },
      },
    ];
    if (!form.anonymous) {
      headers.push({ header: labels.firstName, key: 'firstName', width: 20 });
      headers.push({ header: labels.lastName, key: 'lastName', width: 20 });
    }
    // A GUEST MARKER beside the name columns, whenever a row has no account: its cell holds the
    // reference the guest was given, so a name a guest TYPED (written in the name columns below)
    // never reads as an account's name. Its header is the client's word ("Invité").
    const guestColumn = !form.anonymous && submissions.some((s) => !s.userId);
    if (guestColumn) {
      if (!labels.guest)
        throw new BadRequestException(
          formAreaRefusal('EXPORT_LABEL_MISSING', 'export label "guest" is required')
        );
      headers.push({ header: labels.guest, key: 'guest', width: 16 });
    }
    // A guest's e-mail, when the form asks for it now or an answer carries one from when it did
    // (`guest-identity.ts`): a column of its own. The word is the client's, like every other here.
    const emailColumn =
      askedGuestFields(form.guestFields).includes('email') ||
      submissions.some((s) => !!s.guestEmail);
    if (emailColumn) {
      if (!labels.email)
        throw new BadRequestException(
          formAreaRefusal('EXPORT_LABEL_MISSING', 'export label "email" is required')
        );
      headers.push({ header: labels.email, key: 'guestEmail', width: 28 });
    }
    if (identityWords) {
      for (const field of identityColumns) {
        if (field === 'cursus') {
          headers.push({ header: identityWords.promo, key: 'promo', width: 10 });
          headers.push({ header: identityWords.formation, key: 'formation', width: 14 });
          if (sourceColumn) {
            headers.push({ header: identityWords.source, key: 'cursusSource', width: 12 });
          }
        } else {
          headers.push({ header: identityWords[field], key: field, width: 16 });
        }
      }
    }
    if (form.requiresPayment) {
      headers.push({ header: labels.amount, key: 'total', width: 14 });
      headers.push({ header: labels.status, key: 'status', width: 14 });
    }
    // The accounting columns (G-EXPORT): how it was paid and Lydia's request id, to reconcile the
    // sheet with the payment statement. A paid form only, and only when the client sent the words.
    const accountingWords =
      form.requiresPayment && labels.method && labels.reference
        ? { method: labels.method, reference: labels.reference }
        : null;
    if (form.requiresPayment && !accountingWords) {
      this.logger.debug(
        `[LEGACY] export of ${formId.slice(0, 8)} without the accounting words (a build older than ` +
          'the payment method and reference columns): both columns left out'
      );
    }
    if (accountingWords) {
      headers.push({ header: accountingWords.method, key: 'method', width: 14 });
      headers.push({ header: accountingWords.reference, key: 'reference', width: 36 });
    }
    // The deposit and the balance still owed (G-DEPOSIT, `form-instalments.ts`): on a form that sets a
    // plan, or holding an answer paid in two times. The status column says where the answer stands.
    const planColumns =
      form.requiresPayment &&
      (form.depositCents != null || submissions.some((s) => s.depositCents != null));
    const planWords = planColumns && labels.deposit && labels.balanceLeft ? labels : null;
    if (planColumns && !planWords) {
      this.logger.debug(
        `[LEGACY] export of ${formId.slice(0, 8)} without the deposit words (a build older than the ` +
          'payment in two times): both columns left out'
      );
    }
    if (planWords) {
      headers.push({ header: planWords.deposit as string, key: 'deposit', width: 14 });
      headers.push({ header: planWords.balanceLeft as string, key: 'balanceLeft', width: 14 });
    }
    // The seats of a party and the early-bird discount it got (G-SEATS, G-DATEPRICE; migration 255): written
    // when the form takes more than one seat per answer or sets an early bird, or an answer holds one from
    // when it did. The guests' names are third parties' personal data, so an anonymous form never writes them.
    const seatColumns =
      (form.maxSeatsPerAnswer ?? 1) > 1 || submissions.some((s) => (s.seats ?? 1) > 1);
    const earlyBirdColumn =
      form.earlyBirdPercent != null || submissions.some((s) => s.earlyBirdPercent != null);
    const seatsWords = seatColumns && labels.seats ? labels.seats : null;
    const seatNamesWords =
      seatColumns && !form.anonymous && labels.seatNames ? labels.seatNames : null;
    const earlyBirdWords = earlyBirdColumn && labels.earlyBird ? labels.earlyBird : null;
    if ((seatColumns && !labels.seats) || (earlyBirdColumn && !labels.earlyBird)) {
      this.logger.debug(
        `[LEGACY] export of ${formId.slice(0, 8)} without the seat or early-bird words (a build older ` +
          'than the seat columns): those columns left out'
      );
    }
    if (seatsWords) headers.push({ header: seatsWords, key: 'seats', width: 10 });
    if (seatNamesWords) headers.push({ header: seatNamesWords, key: 'seatNames', width: 30 });
    if (earlyBirdWords) headers.push({ header: earlyBirdWords, key: 'earlyBird', width: 14 });
    // When the respondent last changed the answer (migration 166): on a form that allows it, or
    // holding an answer changed while it did. Blank on an answer never changed. No history is kept.
    const editedColumn = form.allowAnswerEdit || submissions.some((s) => s.editedAt != null);
    if (editedColumn) {
      if (!labels.edited)
        throw new BadRequestException(
          formAreaRefusal('EXPORT_LABEL_MISSING', 'export label "edited" is required')
        );
      headers.push({
        header: labels.edited,
        key: 'editedAt',
        width: 22,
        style: { numFmt: 'dd/mm/yyyy hh:mm:ss' },
      });
    }

    // A choice question's free comment is a column of its own, right after its answer: the answer
    // column stays one value per row to count, and the comment is read beside it. Written when the
    // question takes a comment now or an answer holds one from when it did (`choice-notes.ts`).
    // One column per QUESTION: a text or image block takes no answer, so it has no column.
    const questions = questionItemsOf<FormItemLike>(form.items);
    const wantedCommentColumns = questions
      .filter(
        (item) =>
          item.allowComment || submissions.some((s) => commentText(s.answers, item.id) !== '')
      )
      .map((item) => item.id);
    // A store build older than the comment sends no word for the column: the organiser still gets
    // the export, without it, rather than none at all (`docs/wiki/legacy-compatibility.md`).
    const commentColumns = new Set<string>(labels.comment ? wantedCommentColumns : []);
    if (wantedCommentColumns.length > 0 && !labels.comment) {
      this.logger.debug(
        `[LEGACY] export of ${formId.slice(0, 8)} without the comment word (a build older than the ` +
          `choice comment): ${wantedCommentColumns.length} comment column(s) left out`
      );
    }
    questions.forEach((item) => {
      headers.push({ header: item.label, key: item.id, width: 30 });
      if (commentColumns.has(item.id)) {
        headers.push({
          header: `${item.label} - ${labels.comment}`,
          key: commentKey(item.id),
          width: 30,
        });
      }
    });

    sheet.columns = headers;

    // A file question's cell is a WORD - the file itself is never exported. The words are the
    // client's, like every other one in this file; a form with a file question and a client that
    // did not send them is refused, not written with the id or with English.
    let words: AnswerWords | undefined;
    if (hasFileQuestion(form.items)) {
      if (!labels.file || !labels.fileDeleted) {
        throw new BadRequestException(
          formAreaRefusal(
            'EXPORT_LABEL_MISSING',
            'export labels "file" and "fileDeleted" are required'
          )
        );
      }
      words = {
        file: labels.file,
        fileDeleted: labels.fileDeleted,
        deletedFiles: await this.formFiles.deletedFileIds(submissions.map((s) => s.id)),
      };
    }

    submissions.forEach((sub) => {
      const names = nameMap.get(sub.id) ?? { firstName: null, lastName: null };
      const stored =
        sub.createdAt instanceof Date ? sub.createdAt : new Date(sub.createdAt as string);
      const row: Record<string, unknown> = {
        // An anonymous answer's date is its WEEK, whatever the stored value says (owner, 2026-11-22).
        date: form.anonymous ? anonymousAnswerWeekOf(stored) : stored,
      };
      if (!form.anonymous) {
        // A guest's answer is named by what the guest typed, when the form asked for it.
        row.firstName = names.firstName ?? '';
        row.lastName = names.lastName ?? '';
      }
      if (identityWords) Object.assign(row, identityCells(sub.respondentIdentity, identityWords));
      if (identityWords && sourceColumn) {
        const source = cursusSourceOf(sub.respondentIdentity);
        row.cursusSource =
          source === 'account'
            ? identityWords.sourceAccount
            : source === 'declared'
              ? identityWords.sourceDeclared
              : '';
      }
      if (guestColumn) row.guest = sub.userId ? '' : guestReference(sub.id);
      if (emailColumn) row.guestEmail = sub.guestEmail ?? '';
      if (form.requiresPayment) {
        row.total = (sub.totalPaid || 0) / 100;
        // A status the client had no word for is written AS STORED and accused in the log: the file
        // must not silently read as if this service had translated it.
        const label = labels.statuses[sub.paymentStatus];
        if (label === undefined)
          this.logger.warn(
            `exportSubmissions: no label for payment status "${sub.paymentStatus}" - writing it raw (form ${formId})`
          );
        row.status = label ?? sub.paymentStatus;
      }
      if (accountingWords) {
        // DERIVED, never copied: only cash is stored in `paymentMethod` (`payment-method.ts`).
        // A method with no word is written as its key and accused, like a status; none is blank.
        const method = paymentMethodOf(sub);
        const methodWord = method ? labels.methods?.[method] : '';
        if (method && methodWord === undefined)
          this.logger.warn(
            `exportSubmissions: no label for payment method "${method}" - writing it raw (form ${formId})`
          );
        row.method = method ? (methodWord ?? method) : '';
        row.reference = method === 'online' ? (sub.paymentRequestId ?? '') : '';
      }
      if (planWords) {
        // The deposit this answer owes (blank on an answer paid in one time), and what remains of the
        // total once what landed is counted - only where money counts (a released or refunded row owes none).
        row.deposit = sub.depositCents != null ? sub.depositCents / 100 : '';
        row.balanceLeft =
          sub.depositCents != null &&
          ['paid', 'paid_deposit', 'paid_over_capacity'].includes(sub.paymentStatus)
            ? (sub.totalPaid - paidSoFar(sub)) / 100
            : '';
      }
      if (seatsWords) row.seats = sub.seats ?? 1;
      if (seatNamesWords)
        row.seatNames = Array.isArray(sub.seatNames) ? sub.seatNames.join(', ') : '';
      if (earlyBirdWords) row.earlyBird = sub.earlyBirdPercent ?? '';
      if (editedColumn) row.editedAt = sub.editedAt ? new Date(sub.editedAt) : null;

      // A priced grid reads from the row's lines - what was charged - before the grid as it is now.
      questions.forEach((item) => {
        const cell = answerText(
          sub.answers[item.id],
          item,
          words,
          sub.lines,
          otherText(sub.answers, item.id)
        );
        // A number reads as a NUMBER in the sheet (summable, sortable); a row stored before the
        // format, or by an app that sent text, whose answer is not one stays the text it was.
        row[item.id] =
          item.format === 'number' && isPlainNumberText(item, cell) ? Number(cell) : cell;
        if (commentColumns.has(item.id)) {
          row[commentKey(item.id)] = commentText(sub.answers, item.id);
        }
      });

      sheet.addRow(row);
    });

    if (gridWords) {
      addProductGridSheets(workbook, form.items, submissions, nameMap, labels, gridWords);
      this.logger.debug(
        `[FORMS] export form=${formId.slice(0, 8)}: Articles and Totaux sheets added`
      );
    }

    if (format !== 'xlsx' && gridWords) {
      const sheet = csvSheetName(format, gridWords);
      this.logger.debug(`[FORMS] export form=${formId.slice(0, 8)}: ${format} (sheet "${sheet}")`);
      return {
        buffer: await sheetAsCsv(workbook, sheet),
        title: `${form.title} - ${sheet}`,
        extension: 'csv',
      };
    }

    const buffer = (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
    return { buffer, title: form.title, extension: 'xlsx' };
  }

  /** Subscribes a user to reminders for a form (upsert). Rejects if opensAt is null or already past. */
  async subscribeReminder(formId: string, userId: string) {
    const form = await this.formRepo.findOne({ where: respondentFormWhere(formId) });
    if (!form) throw new NotFoundException(formAreaRefusal('FORM_NOT_FOUND'));
    if (!form.opensAt || new Date(form.opensAt) <= new Date()) {
      throw new BadRequestException(formAreaRefusal('FORM_OPENING_NOT_SCHEDULED'));
    }
    // "Me prévenir" (engagement WP-4): the reader's opening row becomes an ask - one row whether
    // or not they also follow the association, so one opening push.
    await askOpening(this.reminderRepo.manager, 'form', formId, userId, new Date(form.opensAt));
    return { ok: true };
  }

  /** Removes a user's reminder for a form - an ask, or the row they hold as a follower (L24). */
  async unsubscribeReminder(formId: string, userId: string) {
    await cancelOpening(this.reminderRepo.manager, 'form', formId, userId);
    return { ok: true };
  }

  /** Returns whether the user will be told of the form's opening - asked, or as a follower. */
  async checkReminder(formId: string, userId: string) {
    return { subscribed: await isTold(this.reminderRepo.manager, 'form', formId, userId) };
  }

  /** Uploads a banner image for a form and updates imageUrl / imageMediaId. */
  async setImageFromUpload(
    formId: string,
    file: { buffer: Buffer; mimetype: string; size: number },
    callerId: string,
    isGlobalAdmin: boolean,
    authorization: string | undefined
  ) {
    const form = await this.assertFormRewriter(formId, callerId, isGlobalAdmin);
    if (!authorization?.startsWith('Bearer ')) {
      throw new BadRequestException(formAreaRefusal('FORM_AUTHORIZATION_HEADER_MISSING'));
    }
    const mediaId = await this.associationsService.uploadPublicImage(file, authorization);
    const imageUrl = `/api/media/public/${mediaId}`;
    const oldMediaId = form.imageMediaId;
    await this.formRepo.update(formId, { imageMediaId: mediaId, imageUrl });
    if (oldMediaId && oldMediaId !== mediaId) {
      await this.associationsService.releaseMedia(oldMediaId, 'a form banner was replaced');
    }
    return this.formRepo.findOne({ where: { id: formId } });
  }

  /**
   * Uploads the image of a form question (not the banner): a public asset at the 1600 px `content`
   * bound, recorded in `form_item_images` for `formId` - or unbound when null, from the create page,
   * where the form does not exist yet and its first save binds it. Only a manager of an existing
   * form may upload for it. Returns `{ imageUrl }`, the one value the question may store.
   */
  async uploadItemImage(
    formId: string | null,
    file: { buffer: Buffer; mimetype: string; size: number },
    callerId: string,
    isGlobalAdmin: boolean,
    authorization: string | undefined
  ): Promise<{ imageUrl: string }> {
    if (formId !== null) await this.assertFormRewriter(formId, callerId, isGlobalAdmin);
    if (!authorization?.startsWith('Bearer ')) {
      throw new BadRequestException(formAreaRefusal('FORM_AUTHORIZATION_HEADER_MISSING'));
    }
    const mediaId = await this.associationsService.uploadPublicImage(
      file,
      authorization,
      'content'
    );
    try {
      await this.formItemImages.record(mediaId, formId, callerId);
    } catch (err) {
      this.logger.error(
        `[FORM_IMAGE] upload media=${mediaId.slice(0, 8)} stored but its row was not written - deleting it: ${err instanceof Error ? err.message : String(err)}`
      );
      await this.formItemImages.deleteUnrecorded(mediaId);
      throw new ServiceUnavailableException({ statusCode: 503, code: 'try-again' });
    }
    return { imageUrl: questionImageUrl(mediaId) };
  }

  /** Removes the banner image from a form. */
  async clearImage(formId: string, callerId: string, isGlobalAdmin: boolean) {
    await this.assertFormRewriter(formId, callerId, isGlobalAdmin);
    await this.formRepo.update(formId, { imageMediaId: null, imageUrl: null });
    return this.formRepo.findOne({ where: { id: formId } });
  }
}

/**
 * Which path prices an answer (`priceAnswer`): a submit, the form page's `check`, a resume, or a
 * switch to cash (`switchToCash`).
 */
type PricingPath = 'submit' | 'check' | 'resume' | 'cash-switch';

/**
 * A value in ONE spelling whatever the key order: what a `jsonb` column returns (its keys reordered)
 * compared with what was just computed.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
