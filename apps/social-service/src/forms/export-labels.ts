import { formAreaRefusal } from '../common/form-refusal-codes';
import { BadRequestException } from '@nestjs/common';

/**
 * THE WORDS THE XLSX EXPORT IS WRITTEN WITH, SENT BY THE CLIENT THAT HAS THEM.
 *
 * This service has no Paraglide, no locale and no request language it could trust, so before
 * 2026-09-22 it wrote its own English into a file French managers open: `Timestamp`, `First name`,
 * `Amount paid`, and the raw `free` enum in the status column. The fix is not a translation table
 * here - it is to stop this side owning any word at all. The only place that knows the reader's
 * language is the client, so the client sends the five fixed headers and every payment status label
 * it knows, and this side writes exactly what it was handed.
 *
 * `frontend/src/lib/forms/api.ts` holds the mirror of this shape and `exportLabels()` builds it.
 * The two are small, and neither has any behaviour: a drift shows up as a missing header, refused
 * here rather than written blank.
 */
export interface ExportLabels {
  /** Header of the submission timestamp column. */
  date: string;
  /** Header of the respondent's first-name column. */
  firstName: string;
  /** Header of the respondent's last-name column. */
  lastName: string;
  /** Header of the amount column - a paid form only. */
  amount: string;
  /** Header of the payment-status column - a paid form only. */
  status: string;
  /** Every payment status the client knows, by its stored value. */
  statuses: Record<string, string>;
  /**
   * What a FILE question's cell reads when the file is kept, and when the retention purge has
   * deleted it. Optional HERE because only a form with a file question needs them -
   * `exportSubmissions` refuses such a form when they are missing. A client older than the file
   * question cannot have built one, so it is never asked for them.
   */
  file?: string;
  fileDeleted?: string;
  /**
   * Header of a guest's e-mail column (`guest-identity.ts`, migration 138). Optional HERE for the
   * same reason as `file`: only a form that asks guests for it (or holds an answer that carries
   * one) writes the column, and `exportSubmissions` refuses such a form when it is missing.
   */
  email?: string;
  /**
   * Header of the guest marker column: written on a non-anonymous form holding at least one answer
   * with no account, each guest row carrying its reference (`guestReference`), so a name a guest
   * typed is never read as an account's. Optional HERE, required by `exportSubmissions` when the
   * column is written.
   */
  guest?: string;
  /**
   * Header of the "last changed" column (migration 166): when the respondent last changed their
   * answer, blank on an answer never changed. Optional HERE, required by `exportSubmissions` when the
   * column is written - on a form that allows changes, or holding an answer that was changed.
   */
  edited?: string;
  /**
   * The word that follows a question's label in the header of its free-comment column (`Question
   * - Commentaire`, `choice-notes.ts`). Optional HERE: `exportSubmissions` leaves the comment columns
   * out when it is absent (a build older than the comment cannot have sent it, [LEGACY] in
   * `docs/wiki/legacy-compatibility.md`).
   */
  comment?: string;
  /**
   * The accounting columns of a paid form (G-EXPORT, 2026-12-17): the header of the payment-method
   * column, the header of the payment-reference column, and what each stored method reads as.
   * Optional HERE: a store build older than the columns sends none, and `exportSubmissions` then
   * leaves the two columns out ([LEGACY], `docs/wiki/legacy-compatibility.md`) rather than refuse.
   */
  method?: string;
  reference?: string;
  methods?: Record<string, string>;
  /**
   * The two columns of a form paid in two times (G-DEPOSIT): the header of the deposit the answer owes
   * and of the balance still to pay. Optional HERE: a build older than the plan sends none, and
   * `exportSubmissions` then leaves both columns out ([LEGACY]) rather than refuse the export.
   */
  deposit?: string;
  balanceLeft?: string;
  /**
   * The columns of a form that takes several seats per answer or sets an early bird (G-SEATS,
   * G-DATEPRICE): seats of the party, the other guests' names, the early-bird percent applied.
   * Optional HERE: a build older than the columns sends none and the columns are left out ([LEGACY]).
   */
  seats?: string;
  seatNames?: string;
  earlyBird?: string;
  /**
   * The words of the respondent's identity columns (`respondent-identity.ts`, owner 2026-11-16):
   * headers, and what each status and campus reads as. Optional HERE because a store build older
   * than the account fields sends none: `exportSubmissions` then writes the columns in
   * {@link LEGACY_IDENTITY_EXPORT_LABELS} ([LEGACY], `docs/wiki/legacy-compatibility.md`) rather than
   * refuse that organiser's export.
   */
  identity?: IdentityExportLabels;
  /**
   * The words of the priced grid's two sheets (`product-grid-export.ts`). Optional HERE for the same
   * reason as `file`: only a form with a `product_grid` question needs them, and its export is refused
   * `EXPORT_LABELS_PRODUCT_GRID_MISSING` without them.
   */
  productGrid?: ProductGridExportLabels;
}

/** The words of the identity columns, every one required when the object is sent. */
export interface IdentityExportLabels {
  promo: string;
  formation: string;
  status: string;
  campus: string;
  /** What each status reads as: `student`, `staff`. */
  student: string;
  staff: string;
  /** What each campus reads as, by its stored value (`saint-etienne`, `gardanne`). */
  campuses: Record<string, string>;
  /** A declared field an older build could not send (`RespondentIdentity.notDeclared`). */
  notDeclared: string;
  /**
   * The "Source" of the cursus on an anonymous form that reads it from an account (2026-11-21): the
   * header, and what each source reads as. Optional: a build older than that sends none and gets the
   * French defaults ({@link LEGACY_IDENTITY_EXPORT_LABELS}).
   */
  source?: string;
  sourceAccount?: string;
  sourceDeclared?: string;
}

const IDENTITY_KEYS: readonly Exclude<keyof IdentityExportLabels, 'campuses'>[] = [
  'promo',
  'formation',
  'status',
  'campus',
  'student',
  'staff',
  'notDeclared',
];

/**
 * [LEGACY] The identity words of an export asked by a store build older than the account fields,
 * which sends none (`docs/wiki/legacy-compatibility.md`, removal with `minClientVersion` passing
 * the release that carries them). French, the words that build's own French catalogue would have
 * sent (`frontend/messages/fr.json`, `form_respondent_*`), copied here because this service has no
 * catalogue: an organiser on an old app gets the columns, never a refusal.
 */
export const LEGACY_IDENTITY_EXPORT_LABELS: IdentityExportLabels = {
  promo: "Année d'entrée",
  formation: 'Formation',
  status: 'Statut élève / personnel',
  campus: 'Campus',
  student: 'Élève',
  staff: 'Personnel',
  // The campus names are the GRID's own labels (WP-D1b), filled by the export from the database: no campus
  // is named here any more.
  campuses: {},
  notDeclared: 'Non déclaré',
  source: 'Source',
  sourceAccount: 'compte',
  sourceDeclared: 'déclaré',
};

/** The words of the "Articles" and "Totaux" sheets, every one required when the object is sent. */
export interface ProductGridExportLabels {
  /** Sheet names (cut to Excel's 31 characters). */
  articlesSheet: string;
  totalsSheet: string;
  /** Header of the buyer column: a member's name, or `guest` and the reference a guest was given. */
  buyer: string;
  guest: string;
  /** Headers of the grid question, its row, its column and the price category. */
  question: string;
  row: string;
  column: string;
  category: string;
  /** What the "everyone else" category reads as (a guest's, and anybody no category claims). */
  othersCategory: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  /** "Total" (units) and "Amount" (euros) in the totals tables. */
  total: string;
  amount: string;
  /** Titles of the two blocks per grid: paid or free answers, and cash not yet received. */
  received: string;
  awaitingCash: string;
}

/** Every key of `ProductGridExportLabels`, for the check below. */
const PRODUCT_GRID_KEYS: readonly (keyof ProductGridExportLabels)[] = [
  'articlesSheet',
  'totalsSheet',
  'buyer',
  'guest',
  'question',
  'row',
  'column',
  'category',
  'othersCategory',
  'quantity',
  'unitPrice',
  'lineTotal',
  'total',
  'amount',
  'received',
  'awaitingCash',
];

const REQUIRED = ['date', 'firstName', 'lastName', 'amount', 'status'] as const;

/**
 * Reads the `labels` query parameter, or refuses.
 *
 * THERE IS NO DEFAULT AND THERE MUST NOT BE ONE. A missing parameter is a client that has not been
 * updated, and the only thing this side could substitute is the English that was the defect. A
 * refusal names the problem at the one moment somebody can act on it; a silent fallback ships a
 * wrong file that looks right.
 */
export function parseExportLabels(raw: string | undefined): ExportLabels {
  if (!raw) throw new BadRequestException(formAreaRefusal('EXPORT_LABELS_REQUIRED'));

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestException(formAreaRefusal('EXPORT_LABELS_NOT_JSON'));
  }

  if (typeof parsed !== 'object' || parsed === null)
    throw new BadRequestException(formAreaRefusal('EXPORT_LABELS_NOT_OBJECT'));

  const labels = parsed as Record<string, unknown>;
  for (const key of REQUIRED)
    if (typeof labels[key] !== 'string' || labels[key] === '')
      throw new BadRequestException(
        formAreaRefusal('EXPORT_LABEL_MISSING', `export label "${key}" is missing`)
      );

  const statuses = labels.statuses;
  if (typeof statuses !== 'object' || statuses === null || Array.isArray(statuses))
    throw new BadRequestException(
      formAreaRefusal('EXPORT_LABEL_MISSING', 'export label "statuses" is missing')
    );
  for (const [status, label] of Object.entries(statuses))
    if (typeof label !== 'string')
      throw new BadRequestException(
        formAreaRefusal(
          'EXPORT_LABEL_NOT_A_STRING',
          `export label for status "${status}" is not a string`
        )
      );

  for (const key of [
    'file',
    'fileDeleted',
    'email',
    'guest',
    'edited',
    'comment',
    'method',
    'reference',
    'seats',
    'seatNames',
    'earlyBird',
  ] as const)
    if (labels[key] !== undefined && (typeof labels[key] !== 'string' || labels[key] === ''))
      throw new BadRequestException(
        formAreaRefusal(
          'EXPORT_LABEL_NOT_A_STRING',
          `export label "${key}" must be a non-empty string`
        )
      );

  if (labels.methods !== undefined) {
    const methods = labels.methods;
    if (
      typeof methods !== 'object' ||
      methods === null ||
      Array.isArray(methods) ||
      Object.values(methods).some((v) => typeof v !== 'string')
    )
      throw new BadRequestException(formAreaRefusal('EXPORT_LABEL_GROUP_INVALID'));
  }

  if (labels.identity !== undefined) {
    const identity = labels.identity;
    if (typeof identity !== 'object' || identity === null || Array.isArray(identity))
      throw new BadRequestException(
        formAreaRefusal('EXPORT_LABEL_GROUP_INVALID', 'export label "identity" must be an object')
      );
    const words = identity as Record<string, unknown>;
    for (const key of IDENTITY_KEYS)
      if (typeof words[key] !== 'string' || words[key] === '')
        throw new BadRequestException(
          formAreaRefusal('EXPORT_LABEL_MISSING', `export label "identity.${key}" is missing`)
        );
    for (const key of ['source', 'sourceAccount', 'sourceDeclared'] as const)
      if (words[key] !== undefined && (typeof words[key] !== 'string' || words[key] === ''))
        throw new BadRequestException(
          formAreaRefusal(
            'EXPORT_LABEL_NOT_A_STRING',
            `export label "identity.${key}" must be a non-empty string`
          )
        );
    const campuses = words.campuses;
    if (
      typeof campuses !== 'object' ||
      campuses === null ||
      Array.isArray(campuses) ||
      Object.values(campuses).some((v) => typeof v !== 'string')
    )
      throw new BadRequestException(
        formAreaRefusal('EXPORT_LABEL_MISSING', 'export label "identity.campuses" is missing')
      );
  }

  if (labels.productGrid !== undefined) {
    const grid = labels.productGrid;
    if (typeof grid !== 'object' || grid === null || Array.isArray(grid))
      throw new BadRequestException(
        formAreaRefusal(
          'EXPORT_LABEL_GROUP_INVALID',
          'export label "productGrid" must be an object'
        )
      );
    for (const key of PRODUCT_GRID_KEYS) {
      const value = (grid as Record<string, unknown>)[key];
      if (typeof value !== 'string' || value === '')
        throw new BadRequestException(
          formAreaRefusal('EXPORT_LABEL_MISSING', `export label "productGrid.${key}" is missing`)
        );
    }
  }

  return parsed as ExportLabels;
}
