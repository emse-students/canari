import { BadRequestException, Logger } from '@nestjs/common';
import { formAreaRefusal } from '../common/form-refusal-codes';
import { pricedQuestionIds, type PriceMatrix } from '../pricing/price-matrix';
import { FORM_ANSWER_NOT_AN_OPTION, formRefusal } from './answer-bounds';

/**
 * A MENU PER GUEST (G-SEATS leftover, owner 2026-12-27: "a name per guest, and their menu at the
 * gala"). A single-choice or drop-down question may be marked `quotaPerGuest`: an answer taking N
 * seats then names ONE option PER SEAT, in seat order (the respondent first, then the guests in
 * `seatNames` order), instead of one option for the whole party.
 *
 * - STORED as a list of option ids of length `seats`, always (a plain string a client that predates
 *   this sends for one seat is normalised to a one-element list), so every reader sees one shape.
 * - COUNTED one place per element by `option-quota.ts`: a party of three with two "vegetarian" and
 *   one "meat" takes two places of the first and one of the second. A question that is NOT marked
 *   keeps the old rule (the whole party takes the one option, `seats` places).
 * - NEVER PRICED: a per-guest question may carry no option supplement and no price-grid role (v1;
 *   the price of a party is `unit price x seats`, which a different price per guest would break).
 *   Refused at save with the typed 400 `FORM_GUEST_MENU_CONFIG`.
 */

const logger = new Logger('GuestMenu');

const MENU_TYPES = new Set(['single_choice', 'dropdown']);

/** The part of a stored question these rules read. */
export interface GuestMenuItem {
  id?: string;
  type?: string;
  label?: string;
  quotaPerGuest?: boolean | null;
  options?: { id?: string; priceModifier?: number; other?: boolean }[] | null;
}

/** Whether the question asks one option per guest: marked, and of a type that can carry it. */
export function isGuestMenu(item: GuestMenuItem): boolean {
  return item.quotaPerGuest === true && MENU_TYPES.has(item.type ?? '');
}

/**
 * The questions as a save will store them: the mark exists on a single-choice or drop-down question
 * only, and is dropped (logged, not refused: the editor cannot draw anything else) from any other.
 */
export function normaliseGuestMenus<T extends GuestMenuItem>(items: readonly T[] | undefined): T[] {
  return (items ?? []).map((item) => {
    if (item.quotaPerGuest == null) return item;
    if (item.quotaPerGuest === true && MENU_TYPES.has(item.type ?? '')) return item;
    if (item.quotaPerGuest === true) {
      logger.warn(
        `[GUEST_MENU] save: mark dropped from question ${item.id} of type ${item.type ?? '?'}`
      );
    }
    const { quotaPerGuest: _dropped, ...plain } = item;
    return plain as T;
  });
}

/**
 * Refuses a per-guest question that would be priced: an option supplement, an "Autre" (its text is
 * one per answer, not per guest), or a role in the price grid. A typed 400, `FORM_GUEST_MENU_CONFIG`.
 */
export function assertGuestMenuConfig(
  items: readonly GuestMenuItem[] | null | undefined,
  matrix: PriceMatrix | null | undefined
): void {
  const gridQuestions = pricedQuestionIds(matrix);
  for (const item of items ?? []) {
    if (!isGuestMenu(item)) continue;
    const supplement = (item.options ?? []).some((o) => (o.priceModifier ?? 0) > 0);
    const other = (item.options ?? []).some((o) => o.other === true);
    const onGrid = !!item.id && gridQuestions.has(item.id);
    if (supplement || other || onGrid) {
      logger.log(
        `[GUEST_MENU] save refused: question ${item.id} (supplement=${supplement}, other=${other}, grid=${onGrid})`
      );
      throw new BadRequestException(
        formAreaRefusal(
          'FORM_GUEST_MENU_CONFIG',
          `Question "${item.label ?? item.id}" asks a menu per guest: it cannot be priced or have an "Autre".`
        )
      );
    }
  }
}

/** How many times `optionId` appears in a stored or sent answer of a question (a string counts once). */
export function occurrencesOf(value: unknown, optionId: string): number {
  if (typeof value === 'string') return value === optionId ? 1 : 0;
  if (!Array.isArray(value)) return 0;
  return value.filter((v) => v === optionId).length;
}

/**
 * Judges and normalises the per-guest answers of a submit or an edit. For each VISIBLE marked
 * single-choice or drop-down question with an answer. UNMARKED: a string only; a list is refused.
 * MARKED: a string stands for one seat only and becomes a one-element list; a list
 * must hold exactly `seats` strings, each one of the question's own options. Anything else is the
 * typed 400 `FORM_ANSWER_NOT_AN_OPTION` naming the question. An empty answer is left to the
 * required check; a hidden question's answer is not touched (it is dropped by the caller), and
 * neither is an answer equal to the stored one (`stored`, an edit).
 */
export function settleGuestMenus(
  items: readonly GuestMenuItem[],
  answers: Record<string, unknown>,
  visible: ReadonlySet<string>,
  seats: number,
  stored?: Record<string, unknown> | null
): Record<string, unknown> {
  let out = answers;
  for (const item of items) {
    if (!item.id || !MENU_TYPES.has(item.type ?? '') || !visible.has(item.id)) continue;
    const value = answers[item.id];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    // An answer an edit leaves as it was is not judged: a plain string stored before the mark was
    // switched on (it counts `seats` places, `option-quota.ts`) never blocks the edit of another question.
    if (stored && JSON.stringify(stored[item.id]) === JSON.stringify(value)) continue;
    const marked = isGuestMenu(item);
    // An UNMARKED single-choice or drop-down question takes a string only, as before the menu per
    // guest: a list there would count fewer places than the party has seats (`option-quota.ts`).
    if (!marked && typeof value === 'string') continue;
    const list = typeof value === 'string' ? [value] : value;
    const declared = new Set((item.options ?? []).map((o) => o.id).filter(Boolean));
    const valid =
      marked &&
      Array.isArray(list) &&
      list.length === seats &&
      list.every((id) => typeof id === 'string' && declared.has(id));
    if (!valid) {
      logger.log(
        `[GUEST_MENU] refused: question ${item.id} (marked=${marked}) wants ${seats} option(s), got ${
          Array.isArray(list) ? `${list.length} item(s)` : typeof list
        }`
      );
      throw formRefusal(
        FORM_ANSWER_NOT_AN_OPTION,
        `Answer for field ${item.label ?? item.id} must name one option per seat.`,
        item.id
      );
    }
    if (out === answers) out = { ...answers };
    out[item.id] = list;
  }
  return out;
}
