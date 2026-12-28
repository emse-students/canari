import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { isChoiceQuestion } from './answer-options';
import { formRefusal } from './answer-bounds';
import { PENDING_HOLD_CUTOFF_SQL } from './seat-hold';
import { occurrencesOf } from './guest-menu';

/**
 * A QUOTA PER OPTION (G-QUOTA, 2026-12-17): "navette: 50 places", "menu vegetarien: 30".
 *
 * A choice question's option may carry `quota`, a whole number of answers that may pick it. It is a
 * second ceiling beside `maxSubmissions`, read under the SAME lock (`lockFormSeats`) by the SAME
 * writers (a submit, an answer edit, a late payment), so two people cannot both take the last place
 * of an option any more than the last seat of the form.
 *
 * WHICH ANSWERS COUNT (`QUOTA_COUNTED_SQL`): the rows that hold a seat (`seatHoldingWhere`: paid,
 * free, waiting for cash, an online payment within its hold, a promoted one within its hold) AND the
 * rows on the waiting list. A waiting answer holds no seat of the form but it is promised one, and
 * if it picked a place of a limited option that place is its own: counting it is what stops the
 * promotion from overbooking the option. A `paid_over_capacity`, cancelled, expired or refunded row
 * says the person is not in, so its pick is free again. A waiting answer whose person ALSO has a
 * `paid_over_capacity` answer on the form is not counted: it stays waiting (nobody pays twice) and only
 * converts when a place exists, which `planPromotion` checks before it does. Like the seat count, the rule lives in the
 * rows' own status and the hold's own clock, so a lapsed hold frees its place with no job running.
 *
 * A FULL OPTION REFUSES; IT NEVER JOINS THE WAITING LIST. The list queues for places of the FORM; an
 * option has no queue of its own (the audit's G-WAITLIST is the form's). The refusal is typed
 * (`OPTION_FULL`) and names the question, so the page can grey the option beforehand and say which
 * one went while the person was typing.
 *
 * PLACES PER PICK: by default one answer names one option for its whole party, so it takes `seats`
 * places of it. A single-choice question marked `quotaPerGuest` (`guest-menu.ts`) names one option PER
 * SEAT instead and each element of its list takes ONE place; `QuotaOption.perGuest` carries the mark.
 *
 * Not offered on an ANONYMOUS form: its answers wait in `form_answer_held` for their batch, outside
 * the rows counted here, so a quota would not hold (`FORM_ANONYMOUS_OPTION_QUOTA`,
 * `form-option-rules.ts`).
 */

/** The `code` of the 400 an answer picking a full option gets. The client words it. */
export const OPTION_FULL = 'OPTION_FULL';

/** The largest quota a manager may set: a form is nowhere near it, and it bounds the input. */
export const OPTION_QUOTA_MAX = 100000;

const logger = new Logger('OptionQuota');

/** The subset of a stored question these checks read. */
export interface QuotaItem {
  id?: string;
  type?: string;
  label?: string;
  /** A menu per guest (`guest-menu.ts`): each seat names its own option. */
  quotaPerGuest?: boolean | null;
  options?: { id?: string; label?: string; quota?: number | null; other?: boolean }[] | null;
}

/** One limited option of a form. */
export interface QuotaOption {
  itemId: string;
  optionId: string;
  quota: number;
  /** The question is single-choice or drop-down: a LIST answer there is one pick per seat (`isSeatList`). */
  perGuest: boolean;
}

/** The key of an option in a count: the question id and the option id, never joined by a label. */
export function quotaKey(itemId: string, optionId: string): string {
  return `${itemId}\u0000${optionId}`;
}

/** Whether `value` is a quota a save accepts: a whole number from 1 to {@link OPTION_QUOTA_MAX}. */
export function isValidQuota(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= OPTION_QUOTA_MAX;
}

/**
 * Every option of the form that is limited. Only a CHOICE question's options count, and an option
 * with no id cannot be named by an answer, so neither is limited (the save drops both marks).
 */
export function quotaOptionsOf(items: readonly QuotaItem[] | null | undefined): QuotaOption[] {
  const out: QuotaOption[] = [];
  for (const item of items ?? []) {
    if (!isChoiceQuestion(item)) continue;
    for (const option of item.options ?? []) {
      if (option.id && isValidQuota(option.quota)) {
        out.push({
          itemId: item.id,
          optionId: option.id,
          quota: option.quota,
          perGuest: isSeatList(item),
        });
      }
    }
  }
  return out;
}

/**
 * Whether a question's answer is a LIST OF SEATS' PICKS when it is a list: a single-choice or
 * drop-down question (a multiple choice's list is a SET of options for the whole party). Only a
 * menu per guest ever stores a list there, so the TYPE decides the count, never the mark's present
 * state: switching the mark on or off over stored answers leaves every count right.
 */
export function isSeatList(item: { type?: string }): boolean {
  return item.type === 'single_choice' || item.type === 'dropdown';
}

/** Whether any option of the form is limited. */
export function hasOptionQuota(items: readonly QuotaItem[] | null | undefined): boolean {
  return quotaOptionsOf(items).length > 0;
}

/**
 * The questions as a save will store them: a quota exists on a CHOICE question's option with an id,
 * and never on the "Autre" (whose text is free, not a place). The editor cannot draw anything else,
 * so a payload that does (an old editor round-tripping a question turned into text, a hand-made
 * call) is corrected and the correction logged rather than refused - nothing the manager can act
 * on. A value that is not a whole number in range is dropped the same way (the DTO refuses most).
 */
export function normaliseOptionQuotas<T extends QuotaItem>(items: readonly T[] | undefined): T[] {
  return (items ?? []).map((item) => {
    if (!item.options?.some((option) => option.quota != null)) return item;
    const choice = isChoiceQuestion(item);
    let changed = false;
    const options = item.options.map((option) => {
      if (option.quota == null) return option;
      const keeps = choice && !option.other && !!option.id && isValidQuota(option.quota);
      if (keeps) return option;
      logger.warn(
        `[OPTION_QUOTA] save: quota dropped from option ${option.id ?? '(no id)'} of question ` +
          `${item.id} (choice=${choice}, other=${option.other === true})`
      );
      const { quota: _quota, ...plain } = option;
      changed = true;
      return plain;
    });
    return changed ? { ...item, options: options as T['options'] } : item;
  });
}

/**
 * The places an answer takes of one limited option, by the SHAPE stored and the question's type (never
 * the mark's current state): a string is the whole party's one pick, `seats` places; a list on a
 * single-choice question is one pick per seat, one place per element; a list on a multiple choice is
 * a set for the whole party, `seats` places when it names the option. Pure; the SQL says the same.
 */
export function placesTakenBy(
  option: QuotaOption,
  answers: Record<string, unknown> | null | undefined,
  seats: number
): number {
  const value = answers?.[option.itemId];
  // Per element ONLY a COMPLETE list (one pick per seat, every element a string): any other list is read as a set for the
  // whole party, `seats` places per distinct option, so a party never takes fewer places than seats.
  if (
    Array.isArray(value) &&
    option.perGuest &&
    value.length === seats &&
    value.every((v) => typeof v === 'string')
  ) {
    return occurrencesOf(value, option.optionId);
  }
  return pickedIds(value).includes(option.optionId) ? seats : 0;
}

/**
 * Whether an edit FREES a place of any limited option: some option takes fewer places after it than
 * before. Counted in places (`placesTakenBy`), not in membership, so a guest moved off an option
 * another seat of the party still picks frees a place too (the waiting list then moves).
 */
export function freesAPlace(
  limited: readonly QuotaOption[],
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  seats: number
): boolean {
  return limited.some(
    (option) => placesTakenBy(option, before, seats) > placesTakenBy(option, after, seats)
  );
}

/** The option ids an answer's value names, whatever its shape (one id, or a list). */
function pickedIds(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
}

/**
 * The limited options an answer picks: the options of `limited` that `answers` names. Pure, so the
 * submit, the edit and the late payment share one reading of "this answer takes that place".
 */
export function pickedLimited(
  limited: readonly QuotaOption[],
  answers: Record<string, unknown> | null | undefined
): QuotaOption[] {
  return limited.filter((option) => pickedIds(answers?.[option.itemId]).includes(option.optionId));
}

/**
 * The statuses whose pick holds a place of an option, as SQL on a `submissions s` row. The seat
 * count's own predicate (`seatHoldingWhere`) plus the waiting list - see the header.
 */
export const QUOTA_COUNTED_SQL = `(
  s."paymentStatus" IN ('paid', 'paid_deposit', 'free', 'pending_cash')
  OR (s."paymentStatus" = 'waiting' AND NOT EXISTS (
        SELECT 1 FROM submissions t
         WHERE t."formId" = s."formId" AND t."userId" = s."userId"
           AND t."paymentStatus" = 'paid_over_capacity'))
  OR (s."paymentStatus" IN ('pending', 'payment_due')
      AND s."paymentRequestedAt" > ${PENDING_HOLD_CUTOFF_SQL})
)`;

/**
 * The picks of every limited option, over the rows that hold a place, EXCEPT `exceptSubmissionId`
 * (the row being written or edited, which must not count against itself). One scan of the form's
 * answers; `itemIds` keeps the lateral expansion to the limited questions only.
 *
 * A PICK COUNTS THE SEATS OF ITS ANSWER (`sum(s.seats)`, migration 255): one answer names one option
 * for its whole party, so a party of three taking an option takes three places of it
 * (`seats-and-early-bird.ts`). One seat is the old count of rows. A COMPLETE LIST answer
 * (length = seats, strings only, the nested CASE keeps a scalar from reaching `jsonb_array_length`) on a question in `$4` (single-choice or drop-down, `isSeatList`) counts ONE place
 * per element: each seat named its own option (`guest-menu.ts`). Anything else - a string, a multiple
 * choice's set, a short or long list a save never stored but a row may hold - counts `seats` places per
 * DISTINCT option it names (the inner GROUP BY), so a party never takes fewer places than its seats.
 */
export const OPTION_PICKS_SQL = `SELECT "itemId", "optionId", sum(w)::int AS n FROM (
  SELECT a.item_id AS "itemId", (v.elem #>> '{}') AS "optionId",
    CASE WHEN jsonb_typeof(a.val) = 'array' THEN
           CASE WHEN a.item_id = ANY($4::text[]) AND jsonb_array_length(a.val) = s.seats
                     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(a.val) e
                                      WHERE jsonb_typeof(e) <> 'string')
                THEN count(*) ELSE s.seats END
         ELSE s.seats END AS w
  FROM submissions s
  CROSS JOIN LATERAL jsonb_each(
    CASE WHEN jsonb_typeof(s.answers) = 'object' THEN s.answers ELSE '{}'::jsonb END
  ) AS a(item_id, val)
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE jsonb_typeof(a.val)
      WHEN 'array' THEN a.val
      WHEN 'string' THEN jsonb_build_array(a.val)
      ELSE '[]'::jsonb END
  ) AS v(elem)
  WHERE s."formId" = $1 AND a.item_id = ANY($2::text[])
    AND jsonb_typeof(v.elem) = 'string'
    AND NOT (s.id = ANY($3::uuid[]))
    AND ${QUOTA_COUNTED_SQL}
  GROUP BY s.id, a.item_id, a.val, (v.elem #>> '{}'), s.seats
) picks GROUP BY "itemId", "optionId"`;

/** The ids a count leaves out, as the statement's array parameter. */
function exceptIds(except?: string | readonly string[] | null): string[] {
  if (!except) return [];
  return typeof except === 'string' ? [except] : [...except];
}

/** The places taken of each limited option, by {@link quotaKey}. The caller holds the form lock. */
export async function countOptionPicks(
  manager: Pick<EntityManager, 'query'>,
  formId: string,
  limited: readonly QuotaOption[],
  exceptSubmissionId?: string | readonly string[] | null
): Promise<Map<string, number>> {
  const taken = new Map<string, number>();
  if (limited.length === 0) return taken;
  const itemIds = [...new Set(limited.map((option) => option.itemId))];
  const perGuestIds = [
    ...new Set(limited.filter((option) => option.perGuest).map((option) => option.itemId)),
  ];
  const rows = (await manager.query(OPTION_PICKS_SQL, [
    formId,
    itemIds,
    exceptIds(exceptSubmissionId),
    perGuestIds,
  ])) as Array<{ itemId: string; optionId: string; n: number }>;
  for (const row of rows) taken.set(quotaKey(row.itemId, row.optionId), Number(row.n));
  return taken;
}

/**
 * The limited options that `answers` would overbook: those it picks whose places are all taken
 * already. Takes the form lock's word that nothing moves between the count and the write.
 */
export async function overbookedOptions(
  manager: Pick<EntityManager, 'query'>,
  formId: string,
  items: readonly QuotaItem[],
  answers: Record<string, unknown>,
  exceptSubmissionId?: string | readonly string[] | null,
  seats = 1
): Promise<QuotaOption[]> {
  const picked = pickedLimited(quotaOptionsOf(items), answers);
  if (picked.length === 0) return [];
  const taken = await countOptionPicks(manager, formId, picked, exceptSubmissionId);
  return picked.filter(
    (option) =>
      (taken.get(quotaKey(option.itemId, option.optionId)) ?? 0) +
        placesTakenBy(option, answers, seats) >
      option.quota
  );
}

/** The moves that bring a stored row back into the count of places, for the log. */
export type ReentryVia =
  | 'submit'
  | 'edit'
  | 'resume'
  | 'cash-switch'
  | 'late-payment'
  | 'promotion';

/**
 * THE ONE DOOR THROUGH WHICH A ROW THAT HOLDS NO PLACE RE-ENTERS THE COUNT (G-QUOTA).
 *
 * A row counts (`QUOTA_COUNTED_SQL`) or it does not; every write that moves a row from "does not"
 * to "does" asks here first, UNDER THE FORM'S SEAT LOCK, the row itself left out of the count:
 * `resumePayment` (an expired or cancelled answer paid again), `switchToCash` (a lapsed seat
 * re-taken), `markPaid` (a late payment), `planPromotion` (a paid-over-capacity answer made a
 * registration). A move that keeps a row counted (a promotion of a waiting answer, a cash answer
 * validated, a pending one named) needs nothing. The full list, with who checks, is in forms.md.
 *
 * Returns the options the row would overbook; empty means it may re-enter. `exceptAlso` names rows
 * that leave the count in the same step (a waiting answer deleted as its paid twin converts).
 */
export async function optionsOverbookedByRow(
  manager: Pick<EntityManager, 'query'>,
  formId: string,
  items: readonly QuotaItem[],
  row: { id: string; answers?: Record<string, unknown> | null; seats?: number | null },
  via: ReentryVia,
  exceptAlso: readonly string[] = []
): Promise<QuotaOption[]> {
  const full = await overbookedOptions(
    manager,
    formId,
    items,
    row.answers ?? {},
    [row.id, ...exceptAlso],
    Number(row.seats ?? 1)
  );
  if (full.length > 0) {
    logger.log(
      `[OPTION_QUOTA] ${via}: row ${row.id.slice(0, 8)} of form ${formId.slice(0, 8)} would overbook ` +
        `option ${full[0].optionId} of question ${full[0].itemId} (quota ${full[0].quota})`
    );
  }
  return full;
}

/** {@link optionsOverbookedByRow}, refusing `OPTION_FULL` (a person's own act: resume, cash switch). */
export async function assertRowReenters(
  manager: Pick<EntityManager, 'query'>,
  formId: string,
  items: readonly QuotaItem[],
  row: { id: string; answers?: Record<string, unknown> | null; seats?: number | null },
  via: ReentryVia
): Promise<void> {
  await assertOptionPlaces(manager, formId, items, row.answers ?? {}, {
    exceptSubmissionId: row.id,
    via,
    seats: Number(row.seats ?? 1),
  });
}

/**
 * Refuses an answer that picks a full option, `OPTION_FULL`, naming the question. `already` lists
 * the options the row ALREADY holds (an edit that keeps a pick is no new place taken, so a quota
 * lowered below the picks that exist never locks a person out of correcting another question).
 */
export async function assertOptionPlaces(
  manager: Pick<EntityManager, 'query'>,
  formId: string,
  items: readonly QuotaItem[],
  answers: Record<string, unknown>,
  context: {
    exceptSubmissionId?: string | null;
    alreadyHeld?: Record<string, unknown> | null;
    /** What brought the row to this count, for the log line. */
    via?: ReentryVia;
    /** The seats of the answer: each pick takes that many places (1 when absent). */
    seats?: number;
  }
): Promise<void> {
  const full = await overbookedOptions(
    manager,
    formId,
    items,
    answers,
    context.exceptSubmissionId,
    context.seats ?? 1
  );
  const heldSeats = context.seats ?? 1;
  // An option the row already holds stays whatever the quota says now; only the places an edit takes
  // BEYOND those the row held are new demand (a swap or moving a guest off an option is free).
  const refused = full.filter(
    (option) =>
      placesTakenBy(option, answers, heldSeats) >
      placesTakenBy(option, context.alreadyHeld, heldSeats)
  );
  if (refused.length === 0) return;
  const first = refused[0];
  logger.log(
    `[OPTION_QUOTA] refused (${context.via ?? 'submit'}) on form ${formId.slice(0, 8)}: option ${first.optionId} of question ` +
      `${first.itemId} has no place left (quota ${first.quota}, ${refused.length} full pick(s))`
  );
  throw formRefusal(OPTION_FULL, 'This option has no place left.', first.itemId);
}

/** The options that have no place left, as the page is told: question and option ids. */
export async function fullOptionsOf(
  manager: Pick<EntityManager, 'query'>,
  formId: string,
  items: readonly QuotaItem[]
): Promise<{ itemId: string; optionId: string }[]> {
  const limited = quotaOptionsOf(items);
  if (limited.length === 0) return [];
  const taken = await countOptionPicks(manager, formId, limited);
  return limited
    .filter((option) => (taken.get(quotaKey(option.itemId, option.optionId)) ?? 0) >= option.quota)
    .map(({ itemId, optionId }) => ({ itemId, optionId }));
}
