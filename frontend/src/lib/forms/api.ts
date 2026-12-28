import { m } from '$lib/paraglide/messages';
import { assertJsonLeafBudget, packWhenOverBudget } from '$lib/utils/jsonLeafBudget';
import { statusLabels } from './paymentStatus';
import type { WaitlistView } from './waitlist';
import type { SeatHoldView } from './seatHold';
import type { AnswerWords } from './answerText';
import type { PaymentRequestState } from './paymentReturn';
import type { ProductGridLine, ProductGridPrices, ProductGridView } from './productGridContract';
import type { RespondentChoice, RespondentIdentity } from './respondentFields';
import { CAMPUSES, campusLabel } from '$lib/profile/miconnectProfile';
import type { FullOption } from './optionQuota';

export interface FormOption {
  label: string;
  /**
   * Price modifier in cents, added when this option is selected.
   *
   * One modifier, not one per audience: who somebody is decides which CELL of the pricing grid they
   * land in, and a question the grid prices on adds no modifier at all - the cell already carries
   * that choice. See `priceMatrix.ts`.
   */
  priceModifier: number;
  id?: string;
  /**
   * The "Autre" option of a choice question: picking it lets the respondent type what they mean
   * (the text is kept under `otherKey(item.id)`, `answerText.ts`). At most one per question.
   */
  other?: boolean;
  /** How many answers may pick this option (G-QUOTA, `optionQuota.ts`); absent for no limit. */
  quota?: number;
}

export interface FormItem {
  id: string;
  label: string;
  /** Optional help text shown below the question label. */
  description?: string;
  required: boolean;
  type: string;
  options?: FormOption[];
  rows?: string[];
  /**
   * A REQUIRED grid wants every row answered only when this is on; otherwise one answered row is
   * enough (decided 2026-11-06, D5). Read only for `matrix_single` / `matrix_multiple`.
   */
  requireEveryRow?: boolean;
  /** A choice question that takes an optional free comment (kept under `commentKey(id)`). */
  allowComment?: boolean;
  /** A single-choice question answered with one option PER SEAT (`guestMenu.ts`, G-SEATS). */
  quotaPerGuest?: boolean;
  /** A short text question's format (`answerFormat.ts`): `number`, `phone`, `email`; absent: free text. */
  format?: string;
  /** A `number` format's inclusive bounds. */
  min?: number;
  max?: number;
  /** A `number` format accepts decimals; absent or false: whole numbers only. */
  allowDecimals?: boolean;
  scale?: {
    min: number;
    max: number;
    minLabel?: string;
    maxLabel?: string;
  };
  /** Optional image shown under the label and help: `/api/media/public/<id>`, from `uploadFormItemImage`. */
  imageUrl?: string;
  /** The image's text alternative; absent: `questionImageAlt` names the question. */
  imageAlt?: string;
  /** ID of the question this question depends on (branching logic). */
  dependsOn?: string;
  /** Option id that must be selected in the dependsOn question to show this one. */
  dependsValue?: string;
  /**
   * Show this question only to submitters matching these criteria - a cotisation tier, a promo, a
   * formation, or an answer to another question. The generalisation of the pair above, and the same
   * criteria shape the pricing grid is built from.
   */
  showIf?: AudienceCondition | null;
  /**
   * A `product_grid` question's definition: its rows, columns, cap per cell, closed cells and price
   * MODE - what every reader may rely on. A manager's read also carries the price lists
   * (`ProductGrid`); a fill page never reads them from here - the viewer's own prices come resolved
   * as `productGridPrices` (`productGridContract.ts`).
   */
  productGrid?: ProductGridView;
}

/** Cotisation tiers of the beneficiary association; `null` is the base tier. */
export interface CotisationCriterion {
  anyTier?: boolean;
  variantKeys?: (string | null)[];
}

/**
 * One set of criteria, ANDed across whatever is present; absent means no constraint.
 *
 * Mirrors the server's `forms/pricing/audience.ts`. Used for a question's visibility and for who may
 * submit at all - one shape, because it is one predicate on the server.
 */
export interface AudienceCondition {
  cotisation?: CotisationCriterion;
  /**
   * The person holds NONE of these tiers - "ne detient pas" (owner, 2026-10-30, so nobody pays a
   * cotisation twice). Its own key, never beside `cotisation` (the server refuses the pair): an
   * older editor spreads an unknown key through untouched, where it would have dropped a flag.
   * Judged by the server alone, like every profile criterion (`maySubmit`, `hiddenItemIds`).
   */
  notCotisation?: CotisationCriterion;
  /** Promos (ENTRY years) accepted - the promo 2024 entered the school in 2024. */
  promo?: { values: number[] };
  formation?: { values: string[] };
  answer?: { questionId: string; optionIds: string[] };
}

export interface CreateFormPayload {
  title: string;
  description?: string;
  basePrice: number;
  currency: string;
  items: FormItem[];
  maxSubmissions?: number;
  /** Seats one answer may take (1 or absent: one); capacity counts seats (migration 255, `seats.ts`). */
  maxSeatsPerAnswer?: number;
  /** The early-bird discount on the whole answer total, 1 to 90; null clears it (migration 255). */
  earlyBirdPercent?: number | null;
  /** ISO 8601 - the early-bird price ends at this instant; null clears it. */
  earlyBirdEndsAt?: string | null;
  /** Payment in two times (migration 256): the deposit per seat in cents, with the balance date; null for one payment. */
  depositCents?: number | null;
  /** ISO 8601 - the balance is due before this instant; movable, read live. */
  balanceDueAt?: string | null;
  /**
   * A limited form's waiting list (migration 183, owner decision of 2026-11-23): past the capacity,
   * a member's answer waits in line and a freed place registers the first.
   */
  waitlistEnabled?: boolean;
  /** ISO 8601 - submissions blocked until this instant. */
  opensAt?: string;
  /**
   * ISO 8601 - submissions blocked after this instant, after `opensAt`. On an EDIT, absent keeps
   * the stored end (the manager's close included) and `null` clears it.
   */
  closedAt?: string | null;
  requiresPayment?: boolean;
  /**
   * The association the form belongs to. A create names it or nothing; an edit leaves it when
   * absent, and `''` names none. Only a DRAFT may change it - a published form's is fixed
   * (`FORM_ASSOCIATION_FIXED`, docs/wiki/frontend/modules/forms.md).
   */
  associationId?: string;
  paymentMethods?: string[];
  /** Allow the same user to submit multiple times (e.g. product orders). */
  allowMultipleSubmissions?: boolean;
  /**
   * A respondent with an account may change their own answer while the form is open, the questions
   * that touch the price excepted (migration 166). Refused beside `anonymous`.
   */
  allowAnswerEdit?: boolean;
  /**
   * Answers are stored without their author, address or exact time. Free forms only and fixed at
   * creation: the edit screen never sends it and shows it read-only.
   */
  anonymous?: boolean;
  /**
   * Answerable without an account from `/f/:id`. The server holds it to a free form with no
   * audience criterion that takes several answers - a guest has no identity for any of those.
   */
  isPublic?: boolean;
  /**
   * What the form ASKS of whoever it cannot read from an account (`respondentFields.ts`): a guest's
   * `lastName`, `firstName`, `email`, and the declared `cursus`, `status`, `campus` (a guest, or any
   * respondent of an anonymous form), each required once asked. Null or absent asks nothing.
   */
  guestFields?: RespondentChoice[] | null;
  /**
   * What the form JOINS from a member's account to each answer (owner, 2026-11-16): any of
   * `lastName`, `firstName`, `cursus`, `status`, `campus`, read by the server when they send.
   * Served empty on an anonymous form; absent from a server older than it.
   */
  respondentFields?: Exclude<RespondentChoice, 'email'>[];
  /** Whether cash (physical) payment is accepted as an alternative to the online payment. */
  allowCashPayment?: boolean;
  /**
   * Whether online payment is accepted (owner, 2026-11-08); absent keeps the stored value, true for
   * a new form. Off with cash on is a cash-only form.
   */
  allowOnlinePayment?: boolean;
  /**
   * True when the form charges and its organiser cannot collect right now - a list whose delegation
   * was revoked, or whose receiver lost its Lydia (owner, 2026-11-02). DERIVED by the server on every
   * read, never stored: it resumes by itself on a new accepted delegation.
   */
  paymentsPaused?: boolean;
  /** Days after submission before an unvalidated cash payment expires (null = never). */
  cashPaymentExpiryDays?: number;
  /**
   * Days a FILE question's file is kept after each answer, 1 to 30, 7 by default. The answer stays;
   * the file is deleted by the server's purge (`form-file-retention.scheduler.ts`).
   */
  fileRetentionDays?: number;
  /**
   * The pricing grid: `{ dimensions, cells }` in cents, or null for one price for everybody.
   *
   * A matrix rather than a list of price rules, so exactly one cell applies to any person and there
   * is no priority rule anywhere in the feature. Built and read by `priceMatrix.ts`; the server
   * refuses an incomplete one.
   */
  priceMatrix?: unknown;
  /** Who may submit at all; null means anybody. Same criteria shape as a grid's groups. */
  submitCondition?: AudienceCondition | null;
  /**
   * When true, a paid submission grants `associationId`'s cotisation to the submitter - derived
   * server-side at grant time, with the sibling tiers revoked, exactly like a boutique purchase.
   * The frontend never computes a tag: see migration 050 for what a stored one cost.
   */
  grantsCotisation?: boolean;
  /** Which tier `grantsCotisation` grants; null = the base tier. */
  cotisationVariantKey?: string | null;
  /**
   * CREATE ONLY: `true` stores the form as a DRAFT, seen by its managers alone until
   * {@link publishFormDraft}. The server refuses it on an edit.
   */
  draft?: boolean;
  /**
   * CREATE ONLY: the create's idempotency key, minted here so that a create whose answer was lost is
   * sent again as the same create (the server answers the form it stored). Never the form's id: the
   * server mints that. Refused on an edit.
   */
  clientCreateId?: string;
}

/** A form's life (`form-status.ts` on the server): `draft` until published, then for good. */
export type FormStatus = 'draft' | 'published';

export interface Form extends CreateFormPayload {
  id: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Display name of the linked association, resolved server-side for the list AND the single read
   * (`GET /forms/:id`, which the link-preview card draws its "Ouvert · <association>" from).
   *
   * The list covers forms reachable through MANAGE_FORMS as well as one's own, so a row has to say
   * whose form it is - and it says it by NAME. Null for a personal form, and also for a form whose
   * association has since been deleted.
   */
  associationName?: string | null;
  /** Banner/header image URL (public, served via media-service). */
  imageUrl?: string | null;
  /** When a manager closed the form (`GET /forms/:id`); absent or null while it takes answers. */
  closedAt?: string | null;
  /**
   * Whether the form takes answers NOW, judged by the server (every read and the close answer
   * carry it; absent only from a server that predates it, `formWindow.ts`). Never derive it from
   * `opensAt` / `closedAt` against the device clock.
   */
  windowState?: 'open' | 'not-yet' | 'closed';
  /** Answers holding a place (`GET /forms/:id` only): the editor warns before removing an ordered row. */
  submissionCount?: number;
  /** `draft` until a manager publishes it; absent on a server before drafts, which is `published`. */
  status?: FormStatus;
  /**
   * Whether an unpublished revision holds edits (the managers' list only, migration 146): the row
   * says so, and its "Voir le formulaire" opens the preview of those edits.
   */
  hasUnpublishedChanges?: boolean;
  /**
   * The question put to a form left open is still waiting for its answer (the managers' list only,
   * migration 180): the row draws "Ce formulaire est toujours ouvert. Le fermer ?" with its three
   * answers.
   */
  staleOpenAsk?: boolean;
  /**
   * Whether the reader may REWRITE this form (decision 8): the organiser's own members and a
   * personal form's owner. The pencil follows it; the bin and the close do not (a regulator keeps them).
   */
  canRewrite: boolean;
}

/**
 * The unpublished revision of a form (owner, 2026-11-08): the editor's whole payload as last saved,
 * and its compare-and-set number. Revision 0 and no document: nothing was ever saved.
 */
export interface FormDraft {
  revision: number;
  document: CreateFormPayload | null;
  savedAt: string | null;
  /** The client id of the save that wrote this revision: a device copy naming it has landed. */
  saveId?: string | null;
  /**
   * The last save ids that wrote the revision, kept across a publication or a discard: a device copy
   * whose own save is among them landed, whatever another writer built on it since.
   */
  recentSaveIds?: string[];
}

import { apiFetch } from '$lib/utils/apiFetch';
import { getToken } from '$lib/stores/auth';
import { socialUrl } from '$lib/utils/apiUrl';
import { withClientVersionHeader } from '$lib/utils/appVersion';
import { fetchUpload } from '$lib/media';
import { xhrUpload, type XhrUploadOptions } from '$lib/utils/uploadXhr';
import {
  amountBoundsOf,
  askerCountOf,
  openingImmediateOf,
  SocialApiError,
} from '$lib/associations/api';
import { Log } from '$lib/utils/Log';
import { assertWithinRequestBudget } from '$lib/utils/mediaRequestLimits';
import { prepareQuestionImage } from './questionImage';
import { FORM_DRAFT_CONFLICT, FormDraftConflictError } from './draftConflict';

/**
 * A refused call, typed at the THROW: the status always, the server's stable `code` when the body
 * carried one. Read the status with `refusalStatus` and a code with `refusalCode`; never branch on
 * the message. The message is the server's own sentence, or `fallback` when it gave none - a save
 * refused for a reason the manager can fix (a public form with a price) keeps its reason, and the
 * validation pipe's LIST of sentences is joined. It is dev-facing: a screen words the refusal from
 * the status and code (`describeApiRefusal`), not from this.
 *
 * A body that is not JSON (the host WAF's HTML page, a proxy error) carries no code and no
 * sentence, so the fallback reads and the status stays the discriminator.
 */
async function refusal(res: Response, fallback: string): Promise<SocialApiError> {
  const body = await res.json().catch(() => ({}));
  const message = Array.isArray(body.message) ? body.message.join(' ') : body.message;
  const code = typeof body.code === 'string' ? body.code : null;
  const itemId = typeof body.itemId === 'string' ? body.itemId : null;
  Log.i(
    'FORMS',
    `${fallback}: refused status=${res.status} code=${code ?? 'none'} item=${itemId ?? 'none'}`
  );
  return new SocialApiError(
    message || `${fallback} (${res.status})`,
    code,
    res.status,
    amountBoundsOf(body),
    null,
    itemId,
    null,
    askerCountOf(body),
    openingImmediateOf(body)
  );
}

export async function createForm(payload: CreateFormPayload): Promise<Form> {
  const res = await apiFetch(`${socialUrl()}/api/forms`, {
    method: 'POST',
    body: JSON.stringify(packWhenOverBudget(payload, 'createForm')),
  });
  if (!res.ok) throw await refusal(res, 'Failed to create form');
  return res.json();
}

export async function getForms(): Promise<Form[]> {
  const url = `${socialUrl()}/api/forms`;
  const res = await apiFetch(url);
  if (!res.ok) throw await refusal(res, 'Failed to fetch forms');
  return res.json();
}

/**
 * The server ANSWERED 404: this form does not exist (a deleted one included). A type, not a
 * sentence, so a screen renders its own localized "form not found" state by `instanceof` instead of
 * printing whatever English the throw carried.
 */
export class FormNotFoundError extends Error {
  constructor(readonly formId: string) {
    super(`Form ${formId} not found`);
    this.name = 'FormNotFoundError';
  }
}

export async function getForm(id: string): Promise<Form> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}`);
  if (res.status === 404) throw new FormNotFoundError(id);
  if (!res.ok) throw await refusal(res, 'Failed to fetch form');
  const text = await res.text();
  if (!text) throw new Error('Empty response from server');
  return JSON.parse(text) as Form;
}

/** Reads the unpublished revision of a form (managers only). */
export async function getFormDraft(id: string): Promise<FormDraft> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/draft`);
  if (!res.ok) throw await refusal(res, 'Failed to read the form revision');
  return res.json();
}

/**
 * The largest body sent with `keepalive` (the page is being left): engines cap the bodies of all
 * keepalive requests in flight at 64 KiB together. A larger revision is not lost - the device copy
 * holds it until the next send (`draftCopies.ts`).
 */
const KEEPALIVE_BODY_MAX = 60_000;

/**
 * The autosave: stores `document` as the revision after `baseRevision`, under the client's `saveId`.
 * Refused {@link FormDraftConflictError} when another tab, a publication or a discard moved it first;
 * a transport failure throws what `fetch` threw (no status: nobody answered). `leaving`: the page is
 * being hidden or left, so the request is asked to outlive it (`keepalive`) when its body fits.
 */
export async function saveFormDraft(
  id: string,
  baseRevision: number,
  document: CreateFormPayload,
  saveId: string,
  opts: { leaving?: boolean } = {}
): Promise<{ revision: number; savedAt: string }> {
  const body = JSON.stringify(
    packWhenOverBudget({ baseRevision, document, saveId }, 'saveFormDraft')
  );
  const keepalive = opts.leaving === true && body.length <= KEEPALIVE_BODY_MAX;
  if (opts.leaving && !keepalive) {
    Log.d(
      'FORMS',
      `revision of ${id} too large to outlive the page (${body.length}); the device copy holds it`
    );
  }
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/draft`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
    ...(keepalive ? { keepalive } : {}),
  });
  if (res.status === 409) {
    const answer = await res.json().catch(() => ({}));
    if (answer.code === FORM_DRAFT_CONFLICT && typeof answer.revision === 'number') {
      Log.i('FORMS', `revision save of ${id} refused: it is at ${answer.revision}`);
      throw new FormDraftConflictError(
        answer.revision,
        typeof answer.saveId === 'string' ? answer.saveId : null,
        Array.isArray(answer.recentSaveIds)
          ? answer.recentSaveIds.filter((id: unknown): id is string => typeof id === 'string')
          : []
      );
    }
    Log.i('FORMS', `revision save of ${id}: refused status=409 code=${answer.code ?? 'none'}`);
    throw new SocialApiError(
      `Failed to save the form revision (409)`,
      typeof answer.code === 'string' ? answer.code : null,
      409
    );
  }
  if (!res.ok) throw await refusal(res, 'Failed to save the form revision');
  return res.json();
}

/**
 * "Publier les modifications" (and "Publier" for a draft form): applies revision `revision` with the
 * edit's own rules, in one transaction. The edit route's refusals come back unchanged.
 */
export async function publishFormDraft(
  id: string,
  revision: number,
  overwrite = false,
  confirmOpeningNotify: number | null = null
): Promise<{ id: string; status: FormStatus; revision: number }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/draft/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      revision,
      ...(overwrite ? { overwrite } : {}),
      ...(confirmOpeningNotify ? { confirmOpeningNotify } : {}),
    }),
  });
  if (!res.ok) throw await refusal(res, 'Failed to publish the form changes');
  return res.json();
}

/** "Abandonner les modifications": empties revision `revision`; the form stays as published. */
export async function discardFormDraft(
  id: string,
  revision: number
): Promise<{ revision: number }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/draft/discard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision }),
  });
  if (!res.ok) throw await refusal(res, 'Failed to discard the form changes');
  return res.json();
}

/** Uploads a banner image for a form. Returns the updated form with `imageUrl`. */
export async function uploadFormImage(id: string, file: File): Promise<Form> {
  const token = await getToken().catch(() => '');
  const fd = new FormData();
  fd.append('file', file);
  assertWithinRequestBudget(fd);
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${socialUrl()}/api/forms/${id}/image`, {
    method: 'POST',
    headers,
    body: fd,
  });
  if (!res.ok) throw await refusal(res, 'Upload failed');
  return (await res.json()) as Form;
}

/**
 * Uploads the image of a form question, resized with the post preset first
 * (`prepareQuestionImage`). `formId` null: the form is not created yet (the create page) - the
 * server records the image as the caller's, and the form's first save binds it. Returns
 * `{ imageUrl }`, the one value the question may store.
 */
export async function uploadFormItemImage(
  formId: string | null,
  file: File
): Promise<{ imageUrl: string }> {
  const prepared = await prepareQuestionImage(file);
  const token = await getToken().catch(() => '');
  const fd = new FormData();
  fd.append('file', prepared);
  assertWithinRequestBudget(fd);
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const route = formId === null ? 'items/image' : `${formId}/items/image`;
  const res = await fetch(`${socialUrl()}/api/forms/${route}`, {
    method: 'POST',
    headers,
    body: fd,
  });
  if (!res.ok) throw await refusal(res, 'Upload failed');
  return res.json();
}

/**
 * "Dupliquer": a DRAFT copy of the form's questions and settings (never its answers or its dates),
 * titled `title`. `clientCreateId` is minted per click, so a duplicate whose answer was lost and
 * sent again answers the copy already made. Returns the copy's id.
 */
export async function duplicateForm(
  id: string,
  title: string,
  clientCreateId: string
): Promise<{ id: string }> {
  Log.d('FORMS', `duplicating form ${id.slice(0, 8)}`);
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, clientCreateId }),
  });
  if (!res.ok) throw await refusal(res, 'Failed to duplicate form');
  return res.json();
}

/** Deletes a form entirely. */
export async function deleteForm(id: string): Promise<{ ok: boolean }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}`, { method: 'DELETE' });
  if (!res.ok) throw await refusal(res, 'Failed to delete form');
  return res.json();
}

/**
 * "Clore le formulaire" (`closed`) or "Rouvrir": sets or clears the form's end on the server, apart
 * from the editor's unpublished revision. Returns the stored `closedAt` and the server's `windowState`.
 */
export async function setFormClosed(
  id: string,
  closed: boolean
): Promise<{ id: string; closedAt: string | null; windowState?: Form['windowState'] }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/${closed ? 'close' : 'reopen'}`, {
    method: 'POST',
  });
  if (!res.ok) throw await refusal(res, closed ? 'Failed to close form' : 'Failed to reopen form');
  return res.json();
}

/**
 * "Fixer une date" (the question put to a form left open): writes a closing date in the future,
 * apart from the editor's unpublished revision, like "Clore". Refused with `FORM_CLOSING_DATE_PAST`
 * for an instant that is not in the future.
 */
export async function setFormClosingDate(
  id: string,
  closedAtIso: string
): Promise<{ id: string; closedAt: string | null; windowState?: Form['windowState'] }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/closing-date`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ closedAt: closedAtIso }),
  });
  if (!res.ok) throw await refusal(res, 'Failed to set the closing date');
  return res.json();
}

/** "Garder ouvert": answers the question put to a form left open and leaves the form as it is. */
export async function keepFormOpen(id: string): Promise<{ id: string; changed: boolean }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/keep-open`, { method: 'POST' });
  if (!res.ok) throw await refusal(res, 'Failed to keep the form open');
  return res.json();
}

/** Removes the banner image from a form. */
export async function deleteFormImage(id: string): Promise<Form> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/image`, { method: 'DELETE' });
  if (!res.ok) throw await refusal(res, 'Failed to delete form image');
  return res.json();
}

/** One group of a pricing criterion still to be resolved from the submitter's answers. */
export interface AnswerDimensionView {
  id: string;
  questionId: string;
  buckets: { id: string; label: string; values: string[] }[];
}

/**
 * The submitter's own slice of the pricing grid.
 *
 * The server has already resolved everything about WHO they are - cotisation, promo, formation -
 * because the page cannot know those and must not be trusted with them. What comes back is the row
 * that applies to them: the criteria still open (their own answers), and the price each combination
 * leads to. The page totals from this and never derives a rule of its own.
 */
export interface PricingView {
  /**
   * Price before any answer criterion is resolved. `null` when that combination is UNAVAILABLE -
   * the manager marked it as not existing, which is a refusal and not a price of zero. See
   * `CellValue` in `priceMatrix.ts`.
   */
  baseCents: number | null;
  /** The groups that already applied, for display: "Cotisant", "ICM". */
  appliedLabels: string[];
  answerDimensions: AnswerDimensionView[];
  /**
   * Price per combination of the answer groups, keyed by their ids joined with "|". Complete: every
   * combination is present, `null` for the ones that are unavailable.
   */
  cells: Record<string, number | null>;
  /** Questions whose option modifiers must NOT be added - their answer selects a cell instead. */
  ignoredModifierQuestionIds: string[];
}

/**
 * The page's pricing through ONE of the person's cursus (D32): its grid row and its grid prices.
 * `/check` and the public read serve one per distinct cursus, and the page shows the cheapest
 * (`fillPriceState`).
 */
export interface CursusSlice {
  pricing: PricingView | null;
  productGridPrices: ProductGridPrices;
}

/**
 * The caller's state on a form. `withAnswers` (the fill page) asks for their OWN answers too
 * (`myAnswers`); the feed's cards do not ask.
 */
export async function checkSubmission(
  formId: string,
  opts: { withAnswers?: boolean } = {}
): Promise<{
  hasSubmitted: boolean;
  paymentStatus?: string;
  /** The id of the caller's own answer when there is one (a `pending` one is confirmed on load). */
  submissionId?: string;
  formFull: boolean;
  /** The limited options with no place left (G-QUOTA); absent from a server older than it. */
  fullOptions?: FullOption[];
  /**
   * [LEGACY] The FIRST cursus slice alone, read only from a server older than D32
   * (`cursusSlicesOf`). Null when the form has one price for everybody.
   */
  pricing: PricingView | null;
  /** Every distinct cursus slice (D32). Absent from a server older than it. */
  cursusSlices?: CursusSlice[];
  /** Questions hidden from this submitter by a profile criterion, answers aside. */
  hiddenItemIds: string[];
  /** False when a `submitCondition` excludes them. */
  maySubmit: boolean;
  /**
   * Why `submitCondition` excludes them, typed (`FORM_COTISATION_HELD`, `FORM_NOT_OPEN_TO_YOU`),
   * or null. Absent from a server older than it, which reads as null.
   */
  refusalCode?: string | null;
  /**
   * Question id -> this member's prices on that priced grid, the category resolved by the server.
   * Absent from a server older than the priced grid, which holds none.
   */
  productGridPrices?: ProductGridPrices;
  /**
   * The caller's answer whose online payment ended without money and may be paid again
   * ("Reprendre le paiement"), or null - the server decides (open form, a free seat, online
   * accepted, nothing else answering for them). Absent from a server older than it: no action.
   */
  resumable?: ResumableAnswer | null;
  /**
   * The form's waiting list (`waitlist.ts`): whether an answer given now while the form is full
   * would wait in line, and the caller's own rank while theirs waits. Absent from a server older
   * than it: the page then offers no list.
   */
  waitlist?: WaitlistView;
  /**
   * The caller's answer whose online payment ended without money and may be settled IN PERSON
   * instead ("Payer en direct"), or null - the server decides (the form takes cash, open, a free
   * seat, nothing else answering for them). Absent from a server older than it: no action.
   */
  cashSwitchable?: ResumableAnswer | null;
  /** The pending answer's open request can be settled by a retry ("Payer à nouveau"); absent from an older server: not offered. */
  openRetryable?: boolean;
  /**
   * The caller's live seat hold on this capped form ("Reserver ma place", `seatHold.ts`), or null.
   * Absent from a server older than it: the page then offers no hold.
   */
  seatHold?: SeatHoldView | null;
  /**
   * The caller's own answers, newest first, each with the questions that fixed its price - only
   * when asked (`withAnswers`). Always empty on an anonymous form (its rows name nobody). Absent from
   * a server older than it (2026-11-21): the page then draws what it drew before.
   */
  myAnswers?: EditableAnswer[];
}> {
  const query = opts.withAnswers ? '?answers=1' : '';
  const res = await apiFetch(`${socialUrl()}/api/forms/${formId}/check${query}`);
  if (!res.ok) throw await refusal(res, 'Failed to check submission status');
  return res.json();
}

/** An answer whose payment may be resumed, as `GET forms/:id/check` names it. */
export interface ResumableAnswer {
  submissionId: string;
  /** What the resumed payment charges: the answer's own total, in cents. */
  amountCents: number;
}

/**
 * PAYS THE CALLER'S RELEASED ANSWER AGAIN: a new Lydia request for the same answer, its previous
 * payment cancelled, declined or expired. Answers what a submit answers - Lydia's page
 * (`checkoutUrl`), or `alreadyPaid` when the previous request was found paid. A refusal carries its
 * typed `code` (`PAYMENT_IN_PROGRESS`, `PAYMENT_NOT_RESUMABLE`, `FORM_FULL`, `FORM_CLOSED`...).
 */
export async function resumeSubmissionPayment(
  submissionId: string,
  payload: { payerEmail?: string; successUrl?: string; cancelUrl?: string }
): Promise<{ submissionId: string; checkoutUrl?: string; alreadyPaid?: boolean }> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}/resume-payment`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw await refusal(res, 'Failed to resume the payment');
  return res.json();
}

/**
 * ASKS THE BALANCE of the caller's own answer paid in two times (G-DEPOSIT): a new Lydia request
 * for what the deposit left, handed to Lydia like a checkout. The server owns the amount and the
 * rules; a refusal carries its typed `code` (`FORM_BALANCE_NOT_ASKABLE`, `PAYMENT_IN_PROGRESS`...).
 */
export async function payBalance(
  submissionId: string,
  payload: { payerEmail?: string; successUrl?: string; cancelUrl?: string }
): Promise<{ submissionId: string; checkoutUrl?: string; alreadyPaid?: boolean }> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}/pay-balance`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw await refusal(res, 'Failed to pay the balance');
  return res.json();
}

/** What a switch to cash answers: the answer now waits for cash, or its card payment landed. */
export interface CashSwitchReply {
  submissionId: string;
  /** The answer waits for cash (`pending_cash`); absent when `alreadyPaid`. */
  cashPayment?: true;
  /** Until when the answer keeps its seat waiting for cash (ISO); null when the form sets none. */
  cashExpiresAt?: string | null;
  /** The card payment was found PAID while it was being cancelled: nothing was switched. */
  alreadyPaid?: true;
}

/**
 * "PAYER EN DIRECT": the caller's OWN answer, whose card payment failed, now waits for cash - its
 * Lydia request cancelled first by the server, so it can never also be paid online. A refusal
 * carries its typed `code` (`PAYMENT_NOT_SWITCHABLE`, `FORM_CASH_NOT_OFFERED`,
 * `PREVIOUS_PAYMENT_OPEN`, `FORM_FULL`, `FORM_CLOSED`...). A second press answers the same.
 */
export async function switchSubmissionToCash(submissionId: string): Promise<CashSwitchReply> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}/switch-to-cash`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Failed to switch the payment to cash');
  return res.json();
}

/** A form submission enriched with the submitter's first/last name. */
export interface Submission {
  id: string;
  formId: string;
  /** Null on an anonymous form: the answer has no author by design. */
  userId: string | null;
  firstName: string | null;
  lastName: string | null;
  answers: Record<string, unknown>;
  totalPaid: number;
  paymentStatus: string;
  /**
   * Whether the answer holds a seat NOW, judged by the server with the predicate its capacity count
   * uses (the pending hold's clock included). Absent from a server that predates it.
   */
  holdsSeat?: boolean;
  /**
   * A waiting answer whose person ALSO paid over capacity: a refund is owed and the answer cannot be
   * seated meanwhile. Absent from a server that predates it.
   */
  paidTwinOverCapacity?: boolean;
  /** How the answer pays - online (Lydia) or cash; null on a free answer. */
  paymentMethod?: 'online' | 'cash' | null;
  /** What each ordered cell of a priced grid was CHARGED (migration 137); null without a grid. */
  lines?: ProductGridLine[] | null;
  createdAt: string;
  /** When the respondent last changed the answer (migration 166); null if never. */
  editedAt?: string | null;
  /** The reference a PAYING GUEST was given ("1A2B-3C4D"); null on every other row. */
  reference?: string | null;
  /** A waiting answer's place in the arrival order (a bigint, as text); null on any other row. */
  waitlistOrder?: string | null;
  /** When a waiting answer became a registration; null if it never waited. */
  promotedAt?: string | null;
  /** What a guest typed when the public form asked for it (migration 138); null otherwise. */
  guestLastName?: string | null;
  guestFirstName?: string | null;
  guestEmail?: string | null;
  /**
   * What the form kept of who answered (migration 174): joined from the account at submit time, or
   * declared by a guest or an anonymous form's respondent. Null on an answer older than it.
   */
  respondentIdentity?: RespondentIdentity | null;
  /** The file answers of this submission whose file the retention purge has deleted. */
  deletedFileIds?: string[];
  /** The live files of this submission, by id: the name a manager's download is saved under. */
  fileNames?: Record<string, string>;
  /** The seats this answer takes (migration 255); absent from a server that predates it. */
  seats?: number;
  /** The other guests' names, one per extra seat; null for one seat. */
  seatNames?: string[] | null;
  /** The deposit this answer owes up front, frozen at its send (migration 256); null for one payment. */
  depositCents?: number | null;
  /** When the deposit landed, and when the balance did (ISO); null until each. */
  depositPaidAt?: string | null;
  balancePaidAt?: string | null;
  /** The early-bird percent this answer was charged under, frozen at its send; null if none. */
  earlyBirdPercent?: number | null;
  /** The manager's review of this answer (migration 252): null while not reviewed. */
  reviewStatus?: ReviewStatus | null;
  /** The manager's private memo on this answer (migration 252); null if none. */
  reviewNote?: string | null;
}

/** The statuses of a manager's review of an answer (G-REVIEW), mirrored by `answer-review.ts`. */
export const REVIEW_STATUSES = ['shortlisted', 'accepted', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
/** The longest review note, mirrored by `REVIEW_NOTE_MAX` of `answer-review.ts`. */
export const REVIEW_NOTE_MAX = 1000;

/**
 * A MANAGER REVIEWS ONE ANSWER (G-REVIEW): a key left out is kept, `null` clears. Form managers
 * only; refused 409 `FORM_REVIEW_ANONYMOUS` on an anonymous form. Answers the stored review.
 */
export async function reviewSubmission(
  formId: string,
  submissionId: string,
  patch: { status?: ReviewStatus | null; note?: string | null }
): Promise<{ reviewStatus: ReviewStatus | null; reviewNote: string | null }> {
  Log.d('FORMS', `reviewing submission ${submissionId.slice(0, 8)} of form ${formId.slice(0, 8)}`);
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(submissionId)}/review`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }
  );
  if (!res.ok) throw await refusal(res, 'Failed to save the review');
  return res.json();
}

/** Returns all submissions for a form with submitter names (form manager only). */
export async function getSubmissions(formId: string): Promise<Submission[]> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions`);
  if (!res.ok) throw await refusal(res, 'Failed to fetch submissions');
  return res.json();
}

/**
 * One question's results, as the server aggregates them (`GET /forms/:id/results`, G-RESULTS;
 * mirrors `apps/social-service/src/forms/form-results.ts`). `suppressed` is an ANONYMOUS form's
 * question with too few answers to be detailed: it carries no figure at all.
 */
export type QuestionResult =
  | { id: string; label: string; kind: ResultKind; suppressed: true }
  | {
      id: string;
      label: string;
      kind: 'choice';
      suppressed: false;
      multiple: boolean;
      answered: number;
      options: { id: string; label: string; count: number }[];
      /** Picks that name no declared option (an "Autre" write-in, an answer older than a rename). */
      unlisted: number;
    }
  | {
      id: string;
      label: string;
      kind: 'scale';
      suppressed: false;
      answered: number;
      min: number;
      max: number;
      distribution: { value: number; count: number }[];
      mean: number | null;
    }
  | {
      id: string;
      label: string;
      kind: 'matrix';
      suppressed: false;
      multiple: boolean;
      answered: number;
      columns: { id: string; label: string }[];
      rows: { label: string; counts: number[] }[];
    }
  | {
      id: string;
      label: string;
      kind: 'grid';
      suppressed: false;
      answered: number;
      totalUnits: number;
      columns: { id: string; label: string }[];
      rows: { id: string; label: string; units: number[] }[];
      closedCells: string[];
    }
  | { id: string; label: string; kind: 'text'; suppressed: false; answered: number };

export type ResultKind = 'choice' | 'scale' | 'matrix' | 'grid' | 'text';

/** A form's per-question results: the counted answers, the anonymity floor, one entry per question. */
export interface FormResults {
  totalAnswers: number;
  anonymous: boolean;
  /** The fewest answers an anonymous form's question needs before it is detailed; null otherwise. */
  minAnswers: number | null;
  questions: QuestionResult[];
}

/** The per-question results summary of a form, aggregated by the server (form manager only). */
export async function getFormResults(formId: string): Promise<FormResults> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/results`);
  if (!res.ok) throw await refusal(res, 'Failed to fetch the results');
  return res.json();
}

/**
 * How many answers of an anonymous form wait for their batch, and the batch size (manager only). An
 * anonymous form's answers are stored in groups, all of them once the form is closed, so the
 * responses screen says why some are not listed yet.
 */
export async function getHeldAnswers(formId: string): Promise<{ held: number; batchSize: number }> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/held-answers`);
  if (!res.ok) throw await refusal(res, 'Failed to fetch the waiting answers');
  return res.json();
}

/** The accounts that answered a named, internal form, as `GET /forms/:id/respondents` lists them. */
export interface FormRespondents {
  respondents: { id: string; firstName: string | null; lastName: string | null }[];
  /** Respondents whose account no longer exists: counted, never listed. */
  departed: number;
}

/**
 * Who answered a form, to fill a new group's member picker (manager only). The server refuses an
 * anonymous form (`FORM_RESPONDENTS_ANONYMOUS`) and a public one (`FORM_RESPONDENTS_PUBLIC`).
 */
export async function getFormRespondents(formId: string): Promise<FormRespondents> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/respondents`);
  if (!res.ok) throw await refusal(res, 'Failed to fetch the respondents');
  return res.json();
}

/** The payment state of the caller's own submission, read by the return page after Lydia. */
export async function getSubmissionPayment(submissionId: string): Promise<{
  id: string;
  formId: string;
  paymentStatus: string;
  /** The request's state, typed, when the server read it on this call. */
  requestState?: PaymentRequestState;
  /** Paid over capacity by a payer on the waiting list: their place in line is kept. */
  waitlisted?: true;
}> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}`
  );
  if (!res.ok) throw await refusal(res, 'Failed to read the submission');
  return res.json();
}

/**
 * Asks the server to read, at the payment provider, whether a pending online answer was paid, and
 * to record it if so - then answers the submission like `getSubmissionPayment`. The payer's return
 * page calls it, so a payment whose provider callback was lost is still confirmed. A request the
 * payer declined, or that was cancelled or expired, releases the answer: `requestState` says which,
 * and the page offers the retry (`paymentReturnVerdict`).
 */
export async function confirmSubmissionPayment(submissionId: string): Promise<{
  id: string;
  formId: string;
  paymentStatus: string;
  /** The request's state, typed, when the server read it on this call. */
  requestState?: PaymentRequestState;
  /** Paid over capacity by a payer on the waiting list: their place in line is kept. */
  waitlisted?: true;
}> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}/confirm-payment`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Failed to confirm the payment');
  return res.json();
}

/**
 * THE CALLER LEAVES THE WAITING LIST: their own waiting answer is deleted, and everyone behind moves
 * up. A 409 `WAITLIST_ANSWER_NOT_WAITING` when it was promoted meanwhile (it is then a registration,
 * withdrawn like any other).
 */
export async function leaveWaitlist(submissionId: string): Promise<void> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}/leave-waitlist`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Leaving the waiting list failed');
}

/**
 * "RESERVER MA PLACE": holds one seat of a capped form for the caller for ten minutes. A second press
 * answers the same hold. A 400 `FORM_FULL` when no seat is free, `SEAT_HOLD_NOT_AVAILABLE` on a form
 * that holds none, a 409 `ALREADY_ANSWERED` for a person who answered.
 */
export async function holdSeat(formId: string): Promise<SeatHoldView> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/seat-hold`, {
    method: 'POST',
  });
  if (!res.ok) throw await refusal(res, 'Holding a seat failed');
  return (await res.json()) as SeatHoldView;
}

/** "LIBERER MA PLACE": gives the caller's seat hold back. Idempotent. */
export async function releaseSeatHold(formId: string): Promise<void> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/seat-hold`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await refusal(res, 'Releasing a seat failed');
}

/**
 * A MANAGER REGISTERS ONE WAITING ANSWER BY HAND, above the capacity if the form is full; its member
 * is told by the same push as an automatic promotion. A 409 `WAITLIST_ANSWER_NOT_WAITING` when it no
 * longer waits. Requires form manager access.
 */
export async function promoteFromWaitlist(formId: string, submissionId: string): Promise<void> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(submissionId)}/promote`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Promotion from the waiting list failed');
}

/** Deletes a submission. Requires form manager access. */
export async function deleteSubmission(submissionId: string): Promise<void> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}`,
    {
      method: 'DELETE',
    }
  );
  if (!res.ok) throw await refusal(res, 'Failed to delete submission');
}

/**
 * THE WORDS AN EXPORT IS WRITTEN IN, AND WHY THEY TRAVEL WITH THE REQUEST.
 *
 * The xlsx is assembled by `social-service`, and a service has no Paraglide, no locale and no way to
 * acquire either - so until 2026-09-22 it wrote `Timestamp`, `First name`, `Amount paid` and the raw
 * `free` enum into a file a French user opens. Giving the server a table of its own would put
 * user-visible strings somewhere no translator looks, which this repository forbids everywhere else.
 *
 * So the discriminator is carried from where it is already KNOWN: the client is the only thing that
 * has both the locale and the message catalogue, and it sends the words. The server then has no
 * string of its own to get wrong. `ExportLabels` is mirrored by `forms.service.ts` - the same
 * hand-kept pairing `answer-text.ts` already has with `answerText.ts` - and a request without it is
 * refused rather than defaulted, because there is no language to default TO.
 *
 * The form's OWN questions are not in here: their labels were written by whoever built the form, in
 * whatever language they chose, and the server already has them.
 */
export interface ExportLabels {
  date: string;
  firstName: string;
  lastName: string;
  amount: string;
  status: string;
  /** Every payment status this client knows, by its stored value. */
  statuses: Record<string, string>;
  /** What a FILE question's cell reads: the file is never exported, only this word. */
  file: string;
  /** The same cell once the retention purge has deleted the file. */
  fileDeleted: string;
  /** Header of a guest's e-mail column, written when the form asks guests for it. */
  email: string;
  /** Header of the guest marker column (each guest row's reference), written when a row has no account. */
  guest: string;
  /** Header of the "last changed" column, written on a form that allows changes or holds a changed answer. */
  edited: string;
  /** The word after a question's label in the header of its free-comment column (`Question - Comment`). */
  comment: string;
  /** Headers of the payment-method and payment-reference columns, written on a paid form (G-EXPORT). */
  method: string;
  reference: string;
  /** Headers of the deposit and balance-left columns, written on a form paid in two times (G-DEPOSIT). */
  deposit?: string;
  balanceLeft?: string;
  /** Headers of the seats, guest-names and early-bird columns (G-SEATS, G-DATEPRICE). */
  seats?: string;
  seatNames?: string;
  earlyBird?: string;
  /** What each stored payment method reads as (`online`, `cash`). */
  methods: Record<string, string>;
  /** The words of the respondent's identity columns, mirrored by `export-labels.ts`. */
  identity: IdentityExportLabels;
  /**
   * The words of a priced grid's "Articles" and "Totaux" sheets (`product-grid-export.ts`). Sent
   * with every export: the server refuses a grid form's export without them
   * (`EXPORT_LABELS_PRODUCT_GRID_MISSING`), and checks them, unused, on any other form.
   */
  productGrid: ProductGridExportLabels;
}

/** The words of the identity columns (promo, formation, status, campus), mirrored by the server. */
export interface IdentityExportLabels {
  promo: string;
  formation: string;
  status: string;
  campus: string;
  student: string;
  staff: string;
  campuses: Record<string, string>;
  /** A declared field an older build could not send (`RespondentIdentity.notDeclared`). */
  notDeclared: string;
  /** The "Source" column of an anonymous form reading the cursus from the account, and its words. */
  source: string;
  sourceAccount: string;
  sourceDeclared: string;
}

/** The words of the priced grid's two sheets, mirrored by `export-labels.ts`. */
export interface ProductGridExportLabels {
  articlesSheet: string;
  totalsSheet: string;
  buyer: string;
  guest: string;
  question: string;
  row: string;
  column: string;
  category: string;
  othersCategory: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  total: string;
  amount: string;
  received: string;
  awaitingCash: string;
}

/**
 * The labels this client would write an export in, resolved through Paraglide. An `anonymous`
 * form's date column holds the Monday its answers' week starts on (`anonymousAnswerWeekSql`), so
 * its header says "Semaine du", never "Date & heure": the cell is a week, not the day of an answer.
 */
export function exportLabels({ anonymous }: { anonymous: boolean }): ExportLabels {
  return {
    date: anonymous ? m.form_export_col_week() : m.form_list_col_date(),
    firstName: m.form_export_col_first_name(),
    lastName: m.form_export_col_last_name(),
    amount: m.form_list_col_amount(),
    status: m.form_list_col_status(),
    statuses: statusLabels(),
    file: m.form_answer_file(),
    fileDeleted: m.form_answer_file_deleted(),
    email: m.form_guest_identity_email(),
    guest: m.form_submitter_guest(),
    edited: m.form_export_col_edited(),
    comment: m.form_export_col_comment(),
    method: m.form_export_col_method(),
    reference: m.form_export_col_reference(),
    deposit: m.form_deposit_column(),
    balanceLeft: m.form_balance_left_column(),
    seats: m.form_export_col_seats(),
    seatNames: m.form_export_col_seat_names(),
    earlyBird: m.form_export_col_early_bird(),
    methods: { online: m.form_responses_method_online(), cash: m.form_responses_method_cash() },
    identity: {
      promo: m.form_respondent_promo_label(),
      formation: m.form_respondent_formation_label(),
      status: m.form_respondent_field_status(),
      campus: m.form_respondent_field_campus(),
      student: m.form_respondent_status_student(),
      staff: m.form_respondent_status_staff(),
      campuses: Object.fromEntries(CAMPUSES.map((c) => [c, campusLabel(c)])),
      notDeclared: m.form_respondent_not_declared(),
      source: m.form_respondent_source_header(),
      sourceAccount: m.form_respondent_source_account(),
      sourceDeclared: m.form_respondent_source_declared(),
    },
    productGrid: {
      articlesSheet: m.form_export_grid_articles_sheet(),
      totalsSheet: m.form_export_grid_totals_sheet(),
      buyer: m.form_export_grid_buyer(),
      guest: m.form_submitter_guest(),
      question: m.form_export_grid_question(),
      row: m.form_export_grid_row(),
      column: m.form_export_grid_column(),
      category: m.form_export_grid_category(),
      othersCategory: m.form_export_grid_others_category(),
      quantity: m.form_export_grid_quantity(),
      unitPrice: m.form_export_grid_unit_price(),
      lineTotal: m.form_export_grid_line_total(),
      total: m.form_export_grid_total(),
      amount: m.form_export_grid_amount(),
      received: m.form_export_grid_received(),
      awaitingCash: m.form_export_grid_awaiting_cash(),
    },
  };
}

/**
 * The words a FILE answer reads as on this screen, for `answerText`. `deletedFiles` comes from the
 * submissions the server returned (`deletedFileIds`).
 */
export function fileAnswerWords(submissions: Pick<Submission, 'deletedFileIds'>[]): AnswerWords {
  return {
    file: m.form_answer_file(),
    fileDeleted: m.form_answer_file_deleted(),
    deletedFiles: new Set(submissions.flatMap((s) => s.deletedFileIds ?? [])),
  };
}

/** What an answer file's upload returns: the id the answer carries, and what the page shows. */
export interface UploadedAnswerFile {
  fileId: string;
  fileName: string;
  sizeBytes: number;
  contentType: string;
}

/**
 * Uploads the file of one FILE question before the answer is sent. The answer then carries
 * `fileId`; the server accepts it only from the member who uploaded it, for this question.
 *
 * Through `fetchUpload` (an XHR), never `fetch`: it is the one transport that reports how much has
 * left and can be cancelled, which an 8 MiB file on a weak link needs. `transport.signal` cancels
 * (rejecting with `UploadAbortedError`), `transport.onProgress` reports the bytes sent.
 */
export async function uploadFormAnswerFile(
  formId: string,
  itemId: string,
  file: File,
  transport: XhrUploadOptions = {}
): Promise<UploadedAnswerFile> {
  const fd = new FormData();
  fd.append('itemId', itemId);
  fd.append('file', file);
  const res = await fetchUpload(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/files`,
    (token) => ({ method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd }),
    await getToken(),
    transport
  );
  if (!res.ok) throw await refusal(res, 'File upload failed');
  return res.json();
}

/** A guest's upload answers the member's fields plus the claim, shown ONCE (the server keeps its hash). */
export interface UploadedGuestAnswerFile extends UploadedAnswerFile {
  claim: string;
}

/**
 * Uploads a GUEST's file for one FILE question of a public form. No session: `xhrUpload` directly,
 * never `fetchUpload` (whose refresh-and-retry is for a signed-in caller). The answer then cites
 * `fileId` and quotes `claim` in `fileClaims` (`submitPublicForm`); without it the file attaches to
 * nothing and is purged within a day.
 */
export async function uploadPublicFormFile(
  formId: string,
  itemId: string,
  file: File,
  transport: XhrUploadOptions = {}
): Promise<UploadedGuestAnswerFile> {
  const fd = new FormData();
  fd.append('itemId', itemId);
  fd.append('file', file);
  const res = await xhrUpload(
    `${socialUrl()}/api/public/forms/${encodeURIComponent(formId)}/files`,
    { method: 'POST', headers: withClientVersionHeader({}), body: fd },
    transport
  );
  if (!res.ok) throw await refusal(res, 'File upload failed');
  return res.json();
}

/** A manager's download of one answer's file - the only way it is ever read. */
export async function downloadFormAnswerFile(formId: string, fileId: string): Promise<Blob> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/files/${encodeURIComponent(fileId)}`
  );
  if (!res.ok) throw await refusal(res, 'File download failed');
  return res.blob();
}

/**
 * What an export writes: the workbook (one row per answer, and a priced grid's "Articles" and
 * "Totaux" sheets), or ONE of those two grid sheets as CSV. Mirrors `SUBMISSIONS_EXPORT_FORMATS`.
 */
export type SubmissionsExportFormat = 'xlsx' | 'articles-csv' | 'totals-csv';

/** Downloads a form's answers in `format`; a CSV format is refused on a form without a grid. */
export async function exportSubmissions(
  id: string,
  labels: ExportLabels,
  format: SubmissionsExportFormat = 'xlsx'
): Promise<Blob> {
  const query = encodeURIComponent(JSON.stringify(labels));
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${id}/export?labels=${query}&format=${format}`
  );
  if (!res.ok) throw await refusal(res, 'Failed to export submissions');
  return res.blob();
}
/** A submission awaiting cash payment validation. */
export interface PendingCashSubmission {
  id: string;
  formId: string;
  /** Null on a GUEST's answer, from a public form's link: there is no account to name. */
  userId: string | null;
  /** The reference a paying guest was given; null on a member's row. */
  reference?: string | null;
  /** What a guest typed when the public form asked for it (migration 138); null otherwise. */
  guestLastName?: string | null;
  guestFirstName?: string | null;
  guestEmail?: string | null;
  answers: Record<string, unknown>;
  totalPaid: number;
  paymentStatus: string;
  createdAt: string;
}

/** Lists submissions awaiting cash validation for a form (requires form owner or MANAGE_FORMS). */
export async function listPendingCashSubmissions(formId: string): Promise<PendingCashSubmission[]> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions/pending-cash`
  );
  if (!res.ok) throw await refusal(res, 'Failed to fetch pending cash submissions');
  return res.json();
}

/** Validates a cash payment for a submission (requires form owner or MANAGE_FORMS). */
export async function validateCashSubmission(
  formId: string,
  submissionId: string
): Promise<{ ok: boolean }> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(submissionId)}/validate-cash`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Validation failed');
  return res.json();
}

/** Cancels a pending cash submission (requires form owner or MANAGE_FORMS). */
export async function cancelCashSubmission(
  formId: string,
  submissionId: string
): Promise<{ ok: boolean }> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(submissionId)}/cancel-cash`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Cancellation failed');
  return res.json();
}

/** Cancels a pending online-payment submission after payment failure or user abort. */
export async function cancelPendingSubmission(
  submissionId: string
): Promise<{ ok: boolean; alreadyPaid?: boolean }> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/submissions/${encodeURIComponent(submissionId)}/cancel`,
    { method: 'POST' }
  );
  if (!res.ok) throw await refusal(res, 'Cancellation failed');
  return res.json();
}

/**
 * One of the caller's own answers, as `GET :id/my-answers` (those they may still change) and the
 * check's `myAnswers` (all of them, read-only) serve it.
 */
export interface EditableAnswer {
  id: string;
  formId: string;
  answers: Record<string, unknown>;
  totalPaid: number;
  paymentStatus: string;
  createdAt: string;
  editedAt?: string | null;
  /** The questions that touch the price: drawn read-only, never sent changed. */
  lockedItemIds: string[];
  /** The seats this answer takes and its guests' names (a menu per guest is edited per seat). */
  seats?: number;
  seatNames?: string[] | null;
}

/**
 * The caller's answers to this form they may still change - empty when the form does not allow it,
 * is anonymous or is closed. Newest first; one on a single-answer form.
 */
export async function getMyEditableAnswers(formId: string): Promise<EditableAnswer[]> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${encodeURIComponent(formId)}/my-answers`);
  if (!res.ok) throw await refusal(res, 'Failed to fetch your answers');
  return res.json();
}

/**
 * Changes the caller's own answer in place. Refusals carry a `code` (`FORM_ANSWER_LOCKED`, ...),
 * worded by `formSubmitRefusalMessage`; nothing about payment is sent or changed.
 */
export async function editFormAnswer(
  formId: string,
  submissionId: string,
  answers: Record<string, unknown>
): Promise<{ submissionId: string; editedAt: string | null }> {
  const res = await apiFetch(
    `${socialUrl()}/api/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(submissionId)}/answers`,
    { method: 'PUT', body: JSON.stringify(packWhenOverBudget({ answers }, 'editFormAnswer')) }
  );
  if (!res.ok) throw await refusal(res, 'Answer change failed');
  return res.json();
}

export async function submitForm(
  id: string,
  payload: {
    /** Where the payment request goes when Lydia is the provider. Never stored by Canari. */
    payerEmail?: string;
    answers: any;
    successUrl?: string;
    cancelUrl?: string;
    paymentMethod?: 'online' | 'cash';
    /** On an anonymous form, what it asks to be declared (`declaredPayload`); never otherwise. */
    declaredFormation?: string;
    declaredPromo?: number;
    declaredStatus?: string;
    declaredCampus?: string;
    /**
     * The account fields the page displayed as joined to this answer (`joinedAccountFields` of the
     * served form): the server joins only what was announced, and refuses
     * `FORM_RESPONDENT_FIELDS_CHANGED` when the form changed since (principle 1).
     */
    announcedFields?: string[];
    /**
     * The member asked to WAIT IN LINE if the form is full (`offersWaitlistJoin`): the answer is
     * then kept as `waiting`, nothing charged. Never sent otherwise, so a full form still refuses.
     */
    joinWaitlist?: boolean;
    /** The seats this answer takes and the other guests' names (`partyPayload`); absent = one seat. */
    seats?: number;
    seatNames?: string[];
  }
): Promise<any> {
  const res = await apiFetch(`${socialUrl()}/api/forms/${id}/submit`, {
    method: 'POST',
    // The build is named: the server takes an answer without the declared fields only from a
    // build older than the questions that ask them (`respondent-identity.ts`).
    headers: withClientVersionHeader(),
    body: JSON.stringify(packWhenOverBudget(payload, 'submitForm')),
  });
  // Through the one builder, so a payment refusal (`code`, and the amount bounds) is worded by
  // `providerRefusalMessage` in the reader's language rather than shown as the server's prose.
  if (!res.ok) throw await refusal(res, 'Submission failed');
  return res.json();
}

/**
 * What a guest on a public form's link is served: the questions, what they cost, and nothing about
 * its owner. A public form may charge (WP-P1): a base price, option supplements, cash, and a grid on
 * ANSWERS, whose whole slice is `pricing` (a guest has no profile for a grid to resolve).
 */
export type PublicForm = Pick<
  Form,
  | 'id'
  | 'title'
  | 'description'
  | 'imageUrl'
  | 'items'
  | 'opensAt'
  | 'anonymous'
  | 'basePrice'
  | 'currency'
  | 'allowCashPayment'
  | 'paymentsPaused'
  | 'maxSeatsPerAnswer'
  | 'earlyBirdPercent'
  | 'earlyBirdEndsAt'
> & {
  closedAt?: string | null;
  windowState?: 'open' | 'not-yet' | 'closed';
  /** What the page asks a guest about who they are; [] asks nothing (`respondentFields.ts`). */
  guestFields: RespondentChoice[];
  formFull: boolean;
  /** The limited options with no place left (G-QUOTA); absent from a server older than it. */
  fullOptions?: FullOption[];
  /** Days an answer's file is kept, said under a FILE question; absent from an older server. */
  fileRetentionDays?: number;
  /** [LEGACY] the one slice, read only from a server older than D32 (`cursusSlicesOf`). */
  pricing: PricingView | null;
  /** A guest's slices - one, a guest having no cursus. Absent from a server older than D32. */
  cursusSlices?: CursusSlice[];
  /** Question id -> a guest's prices on that priced grid ("everyone else", or the one list). */
  productGridPrices?: ProductGridPrices;
};

/**
 * What a guest's submit answers: that it was taken, and when the form charges, Lydia's payer page
 * to go to or that cash is owed to the organiser. Never a submission id.
 */
export interface PublicSubmitReply {
  ok: true;
  checkoutUrl?: string;
  cashPayment?: true;
  /** With `cashPayment`: the reference the guest gives the organiser. */
  reference?: string;
}

/**
 * What the guest return page reads about a paid answer, for whoever holds its receipt (WP-P2): the
 * reference to give the organiser, the amount, and where the payment stands. Never an id.
 */
export interface GuestReceipt {
  reference: string;
  formId: string;
  totalPaid: number;
  currency: string;
  paymentStatus: string;
  /** The provider state the server read on THIS call; absent when none was. */
  requestState?: PaymentRequestState;
  /** The failed card payment may be settled in person instead ("Payer en direct"). */
  cashSwitchOffered?: true;
}

/**
 * Confirms a guest's payment from its RECEIPT - the proof Lydia's return URL carries instead of a
 * session. The server reads the answer's own request at Lydia; nothing else from the URL is sent.
 * The receipt goes in the body, so it stays out of access logs. Plain `fetch`: a guest has no
 * session. A refusal is a `SocialApiError` (404: no answer has this receipt; 429: the per-receipt
 * limit on asking Lydia).
 */
export async function confirmGuestReceipt(receipt: string): Promise<GuestReceipt> {
  const url = `${socialUrl()}/api/public/forms/receipts/confirm`;
  const body = JSON.stringify({ receipt });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) throw await refusal(res, 'Receipt could not be read');
  return res.json();
}

/**
 * "PAYER EN DIRECT" for the answer a guest's RECEIPT proves: it now waits for cash, its Lydia
 * request cancelled first by the server. Answers the receipt's own view (`paymentStatus`
 * `pending_cash` and the reference to give the organiser). Plain `fetch`, the receipt in the body,
 * as `confirmGuestReceipt`; a refusal is a `SocialApiError` carrying its typed code.
 */
export async function switchGuestReceiptToCash(receipt: string): Promise<GuestReceipt> {
  const url = `${socialUrl()}/api/public/forms/receipts/switch-to-cash`;
  const body = JSON.stringify({ receipt });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) throw await refusal(res, 'Payment could not be switched to cash');
  return res.json();
}

/** Why a public form could not be read: it is not there (or not public), or the call failed. */
export class PublicFormUnavailableError extends Error {
  constructor(readonly notFound: boolean) {
    super(notFound ? 'Public form not found' : 'Public form could not be loaded');
    this.name = 'PublicFormUnavailableError';
  }
}

/**
 * Reads a public form WITHOUT a session - plain `fetch`, never `apiFetch`, whose refresh-and-retry
 * is for a signed-in caller and would send a guest's browser to a token endpoint for nothing.
 */
export async function getPublicForm(id: string): Promise<PublicForm> {
  const res = await fetch(`${socialUrl()}/api/public/forms/${encodeURIComponent(id)}`);
  if (!res.ok) throw new PublicFormUnavailableError(res.status === 404 || res.status === 400);
  return res.json();
}

/**
 * Sends one guest answer. `website` is the honeypot the page hides from people; the server drops
 * any answer that fills it. A paid answer carries the address Lydia sends the request to
 * (`payerEmail`, never stored) and the method - or, when the form asks the guest's e-mail, that
 * e-mail (`guestEmail`, stored with the answer) is the address, typed once. A refusal is thrown through the one builder, so a
 * payment refusal (`code`, the amount bounds) is worded by `providerRefusalMessage`.
 */
export async function submitPublicForm(
  id: string,
  payload: {
    answers: Record<string, unknown>;
    website: string;
    /** The seats and the other guests' names (`partyPayload`); absent = one seat. */
    seats?: number;
    seatNames?: string[];
    payerEmail?: string;
    paymentMethod?: 'online' | 'cash';
    /** Only the fields the form asks (`guestIdentityPayload`); the server refuses any other. */
    guestLastName?: string;
    guestFirstName?: string;
    guestEmail?: string;
    /** What the form asks a guest to declare (`declaredPayload`); the server refuses any other. */
    declaredFormation?: string;
    declaredPromo?: number;
    declaredStatus?: string;
    declaredCampus?: string;
    /** The claims of the answer's files (`uploadPublicFormFile`), one per file question, at most 20. */
    fileClaims?: { fileId: string; claim: string }[];
  }
): Promise<PublicSubmitReply> {
  const url = `${socialUrl()}/api/public/forms/${encodeURIComponent(id)}/submit`;
  const body = JSON.stringify(packWhenOverBudget(payload, 'submitPublicForm'));
  // A guest has no session, so this plain `fetch` is not under `trackedFetch`: the leaf guard is
  // called here directly (`jsonLeafBudget.ts`).
  assertJsonLeafBudget('POST', url, body);
  const res = await fetch(url, {
    method: 'POST',
    // Named, as a member's submit is (`submitForm`).
    headers: withClientVersionHeader({ 'Content-Type': 'application/json' }),
    body,
  });
  if (!res.ok) throw await refusal(res, 'Submission failed');
  return res.json();
}
